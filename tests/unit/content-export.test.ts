import { describe, expect, it } from "vitest";
import { buildPayload } from "@/lib/ai/redact";
import { DRAFT_SYSTEM } from "@/lib/ai/prompts";
import { caseStudySchema, orderChosen, toPrinted } from "@/lib/content/case-studies";
import { buildHistory, showValue, type RevisionRow } from "@/lib/content/history";
import { changedParts, computeBasis } from "@/lib/draft/basis";
import { centsToDecimal, csvCell, formatLocalDateTime, toCsv } from "@/lib/export/csv";
import { eventCsvRows, REGISTER_HEADER, registerCsvRows } from "@/lib/export/rows";
import { emptyIntake } from "@/lib/intake/types";
import type { RegisterRow } from "@/lib/register/filter";

// Invented clients only.

describe("CSV cells", () => {
  it("shows anything a spreadsheet would run as a formula as text", () => {
    for (const bad of ["=1+1", "+1", "-1", "@SUM(A1)", "\t=1", "\r=1", "  =HYPERLINK(\"http://x\")", " =1", "＝1", "＋1", "－1", "＠x"]) {
      expect(csvCell(bad).startsWith(`"'`)).toBe(true);
    }
    expect(csvCell('=HYPERLINK("http://evil.example","click")')).toBe(`"'=HYPERLINK(""http://evil.example"",""click"")"`);
  });

  it("leaves normal text and our own numbers alone, and quotes every cell", () => {
    expect(csvCell("Brightline Physio")).toBe('"Brightline Physio"');
    expect(csvCell("Say \"hi\", then go")).toBe('"Say ""hi"", then go"');
    expect(csvCell("line one\nline two")).toBe('"line one\nline two"');
    expect(csvCell(-5)).toBe('"-5"');
    expect(csvCell(42)).toBe('"42"');
    expect(csvCell(null)).toBe('""');
    expect(csvCell(undefined)).toBe('""');
  });

  it("writes a UTF-8 byte-order mark and CRLF line endings", () => {
    const csv = toCsv(["A", "B"], [["x", "=y"]]);
    expect(csv).toBe('﻿"A","B"\r\n"x","\'=y"\r\n');
  });

  it("turns integer cents into plain decimals without floating point", () => {
    expect(centsToDecimal(0)).toBe("0.00");
    expect(centsToDecimal(5)).toBe("0.05");
    expect(centsToDecimal(123456)).toBe("1234.56");
    expect(centsToDecimal(900719925474099)).toBe("9007199254740.99");
    expect(centsToDecimal(null)).toBe("");
  });

  it("prints times in the business time zone", () => {
    expect(formatLocalDateTime("2026-12-31T23:30:00Z", "Africa/Lagos")).toBe("2027-01-01 00:30");
    expect(formatLocalDateTime("2026-06-01T08:05:00Z", "UTC")).toBe("2026-06-01 08:05");
    expect(formatLocalDateTime(null, "UTC")).toBe("");
  });
});

const row = (p: Partial<RegisterRow>): RegisterRow => ({
  id: "p1",
  reference: "PRO-2026-0001",
  company: "Okoro Family Farms",
  status: "draft",
  isTest: false,
  ownerId: "u1",
  ownerName: "Test Sales",
  createdAt: "2026-12-01T10:00:00Z",
  updatedAt: "2026-12-02T10:00:00Z",
  version: null,
  totals: [],
  totalsFrozen: false,
  outcome: null,
  outcomeReason: null,
  followUpOn: null,
  firstSentAt: null,
  ...p,
});

describe("register export", () => {
  it("keeps one-off, monthly and milestone totals in separate columns", () => {
    const [r] = registerCsvRows(
      [
        row({
          totals: [
            { billing: "one_off", label: "one-off", total_cents: 800000, total_max_cents: null },
            { billing: "monthly", label: "per month", total_cents: 15000, total_max_cents: 20000 },
          ],
          totalsFrozen: true,
        }),
      ],
      "Africa/Lagos",
      "2026-12-31",
    );
    const at = (h: string) => r[REGISTER_HEADER.indexOf(h)];
    expect(at("One-off total")).toBe("8000.00");
    expect(at("One-off total (max of range)")).toBe("");
    expect(at("Monthly total")).toBe("150.00");
    expect(at("Monthly total (max of range)")).toBe("200.00");
    expect(at("Milestones total")).toBe("");
    expect(at("Currency")).toBe("USD");
    expect(at("Totals frozen in version")).toBe("yes");
    expect(r).toHaveLength(REGISTER_HEADER.length);
  });

  it("escapes a client name typed as a formula", () => {
    const csv = toCsv(REGISTER_HEADER, registerCsvRows([row({ company: "=cmd|' /C calc'!A0" })], "UTC", "2026-12-31"));
    expect(csv).toContain(`"'=cmd|' /C calc'!A0"`);
    expect(csv).not.toContain(`,"=cmd`);
  });

  it("labels statuses and outcomes in plain words", () => {
    const [r] = registerCsvRows(
      [row({ status: "delivered", outcome: "lost", outcomeReason: "Price", version: { number: 2, state: "approved", submittedAt: "2026-12-10T09:00:00Z" } })],
      "UTC",
      "2026-12-31",
    );
    expect(r[REGISTER_HEADER.indexOf("Status")]).toBe("Sent");
    expect(r[REGISTER_HEADER.indexOf("Outcome")]).toBe("Lost");
    expect(r[REGISTER_HEADER.indexOf("Latest version")]).toBe(2);
    expect(r[REGISTER_HEADER.indexOf("Submitted")]).toBe("2026-12-10 09:00");
  });
});

describe("event log export", () => {
  it("names people and proposals, and marks system events", () => {
    const rows = eventCsvRows(
      [
        { id: 7, occurred_at: "2026-12-31T12:00:00Z", event_type: "proposal.created", summary: "Proposal PRO-2026-0001 created", actor_id: "u1", proposal_id: "p1" },
        { id: 8, occurred_at: "2026-12-31T12:01:00Z", event_type: "cron.daily", summary: "-done", actor_id: null, proposal_id: null },
      ],
      new Map([["u1", "Test Sales"]]),
      new Map([["p1", "PRO-2026-0001"]]),
      "Africa/Lagos",
    );
    expect(rows[0]).toEqual([7, "2026-12-31 13:00", "2026-12-31T12:00:00.000Z", "proposal.created", "Test Sales", "PRO-2026-0001", "Proposal PRO-2026-0001 created"]);
    expect(rows[1][4]).toBe("System");
    expect(toCsv(["s"], [[rows[1][6]]])).toContain(`"'-done"`);
  });
});

describe("case studies", () => {
  const cs = { title: "Booking for a dental group", summary: "Online booking for 4 clinics; budget was $12,000. Contact ana@lakeside.example." };

  it("sends the AI only the title and summary, with amounts and emails removed", () => {
    const p = buildPayload({ intake: { ...emptyIntake(), company_name: "Brightline Physio" }, lineItems: [], attachments: [], caseStudies: [cs], includeTimelineLength: false });
    expect(p.text).toContain('<case_study id="C1" title="Booking for a dental group">');
    expect(p.text).toContain("[amount removed]");
    expect(p.text).toContain("[email removed]");
    expect(p.text).not.toContain("12,000");
    expect(p.text).not.toContain("ana@");
    expect(p.sources.find((s) => s.id === "C1")?.label).toBe("Case study: Booking for a dental group");
  });

  it("sends nothing about case studies when none are chosen, and the prompt says not to mention past work then", () => {
    const p = buildPayload({ intake: emptyIntake(), lineItems: [], attachments: [], includeTimelineLength: false });
    expect(p.text).not.toContain("case_stud");
    expect(DRAFT_SYSTEM).toContain("If <case_studies> is absent, do not mention past work at all.");
  });

  it("keeps the chosen order and reports retired ones", () => {
    const r = orderChosen(["b", "x", "a"], [{ id: "a" }, { id: "b" }]);
    expect(r.chosen.map((c) => c.id)).toEqual(["b", "a"]);
    expect(r.unavailable).toBe(1);
  });

  it("prints the approved text, never the summary", () => {
    expect(toPrinted({ title: "T", client_label: "A dental group", body: "Full text." })).toEqual({ title: "T", clientLabel: "A dental group", body: "Full text." });
  });

  it("validates the admin form", () => {
    expect(caseStudySchema.safeParse({ title: " ", client_label: "", summary: "s", body: "b", cleared: true }).success).toBe(false);
    expect(caseStudySchema.safeParse({ title: "t", client_label: "", summary: "s".repeat(601), body: "b", cleared: true }).success).toBe(false);
    expect(caseStudySchema.safeParse({ title: "t", client_label: "", summary: "s", body: "b", cleared: true }).success).toBe(true);
  });

  it("marks only sections that cite a case study as out of date when the choice changes", () => {
    const intake = emptyIntake();
    const before = computeBasis(intake, [], ["a"]);
    const after = computeBasis(intake, [], ["a", "b"]);
    const citing = { key: "approach" as const, sources: [{ source: "C1", statement: "", quote: "", verified: true, sourceLabel: "" }], basis: before };
    const notCiting = { key: "approach" as const, sources: [], basis: before };
    expect(changedParts(citing as never, after)).toEqual(["case_studies"]);
    expect(changedParts(notCiting as never, after)).toEqual([]);
    // Sections saved before this existed have no case_studies fingerprint and stay current.
    const { case_studies: _omit, ...old } = before;
    void _omit;
    expect(changedParts({ ...citing, basis: old } as never, after)).toEqual([]);
  });
});

describe("content history", () => {
  const rev = (p: Partial<RevisionRow> & { id: number }): RevisionRow => ({
    content_type: "setting",
    content_key: "proposal_terms",
    value: {},
    changed_fields: [],
    is_baseline: false,
    changed_by: "u1",
    changed_at: "2026-12-31T10:00:00Z",
    ...p,
  });

  it("shows who changed which field, with before and after, newest first", () => {
    const h = buildHistory(
      [
        rev({ id: 3, value: { revision_rounds: 3, exclusions: "Hosting" }, changed_fields: ["revision_rounds"] }),
        rev({ id: 1, value: { revision_rounds: 2, exclusions: "Hosting" }, is_baseline: true, changed_by: null }),
      ],
      new Map([["u1", "Test Admin"]]),
    );
    expect(h.map((e) => e.kind)).toEqual(["changed", "start"]);
    expect(h[0]).toMatchObject({ by: "Test Admin", changes: [{ field: "revision_rounds", label: "Revision rounds", before: "2", after: "3" }] });
    expect(h[1].by).toBe("Unknown (before history started)");
  });

  it("formats rate card values readably", () => {
    expect(showValue("max_discount_bps", 1500)).toBe("15%");
    expect(showValue("items", [{ service: "Website", unit: "page", min_unit_price_cents: 25000 }])).toBe("Website (page): minimum $250.00");
    expect(showValue("cleared", false)).toBe("no");
    expect(showValue("standard_terms", "")).toBe("(empty)");
    expect(showValue("standard_terms", "x".repeat(2500))).toContain("2,500 characters in total");
  });
});
