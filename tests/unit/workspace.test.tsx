import { renderToBuffer } from "@react-pdf/renderer";
import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { changedParts, computeBasis, sectionDependencies } from "@/lib/draft/basis";
import { blocksToText, textToBlocks } from "@/lib/draft/markup";
import { emptyIntake, emptyLineItem, type Intake, type LineItem } from "@/lib/intake/types";
import { buildPricing, percentOf } from "@/lib/pdf/pricing";
import { addDays, buildDocData } from "@/lib/pdf/proposal-data";
import { DEFAULT_PROFILE, DEFAULT_RATE_CARD, DEFAULT_TERMS, missingRequiredSettings, proposalTermsSchema, snapshotFromRows } from "@/lib/settings/schema";
import { registerPdfFonts } from "@/pdf/fonts";
import { ProposalDocument } from "@/pdf/proposal-document";

describe("section text format", () => {
  it("round-trips paragraphs, bullets and bold", () => {
    const blocks = [
      { type: "paragraph" as const, text: "We will build **two** dashboards." },
      { type: "bullets" as const, items: ["Sales view", "Stock view"] },
    ];
    expect(textToBlocks(blocksToText(blocks)).blocks).toEqual(blocks);
  });

  it("removes headings, links and HTML and says so", () => {
    const r = textToBlocks("# Heading\nSee [our site](https://x.example) <b>now</b>\n\n- one\n* two");
    expect(r.changed).toBe(true);
    expect(r.blocks).toEqual([
      { type: "paragraph", text: "See our site now" },
      { type: "bullets", items: ["one", "two"] },
    ]);
  });

  it("refuses empty and oversized sections instead of cutting them silently", () => {
    expect(textToBlocks("   \n\n ").problems[0]).toMatch(/empty/);
    expect(textToBlocks(Array.from({ length: 9 }, (_, i) => `Para ${i}`).join("\n\n")).problems[0]).toMatch(/at most 8/);
    expect(textToBlocks(Array.from({ length: 16 }, (_, i) => `- item ${i}`).join("\n")).problems.join(" ")).toMatch(/at most 15 items/);
  });
});

describe("may be out of date", () => {
  const intake: Intake = { ...emptyIntake(), project_scope: "Booking app for 3 clinics", deliverables: "Booking site", pricing_type: "fixed" };
  const lines: LineItem[] = [{ ...emptyLineItem(), description: "Build", unit_price_cents: 100 }];
  const basis = computeBasis(intake, lines);

  it("flags only sections that relied on the changed part", () => {
    const now = computeBasis({ ...intake, project_scope: "Booking app for 4 clinics" }, lines);
    const scope = { key: "scope" as const, sources: [], basis };
    const intro = { key: "introduction" as const, sources: [], basis };
    const introCitingScope = { key: "introduction" as const, sources: [{ statement: "", source: "intake.project_scope", sourceLabel: "", quote: "", verified: true }], basis };
    expect(changedParts(scope, now)).toEqual(["scope"]);
    expect(changedParts(intro, now)).toEqual([]);
    expect(changedParts(introCitingScope, now)).toEqual(["scope"]);
  });

  it("ignores whitespace-only edits and amounts (amounts never reach the prose)", () => {
    expect(computeBasis({ ...intake, project_scope: "  Booking app   for 3 clinics " }, lines)).toEqual(basis);
    const repriced: LineItem[] = [{ ...lines[0], unit_price_cents: 999 }];
    expect(computeBasis(intake, repriced)).toEqual(basis);
    expect(computeBasis(intake, [{ ...lines[0], description: "Build and host" }]).pricing).not.toBe(basis.pricing);
  });

  it("sections saved before tracking existed report nothing (the draft-level notice covers them)", () => {
    expect(changedParts({ key: "scope", sources: [], basis: {} }, computeBasis({ ...intake, project_scope: "x" }, lines))).toEqual([]);
    expect(sectionDependencies({ key: "implementation", sources: [] })).toEqual(["scope", "deliverables", "timeline"]);
  });
});

describe("printed pricing", () => {
  const base = { pricing_type: "fixed" as const, tax_treatment: "exclusive" as const, deposit_mode: "percent" as const, deposit_bps: 5000, payment_terms: "deposit_balance_on_delivery" };
  const item = (description: string, cents: number, extra: Partial<LineItem> = {}): LineItem => ({ ...emptyLineItem(), description, unit_price_cents: cents, ...extra });

  it("keeps one-off and monthly totals apart, with deposit and wording from settings", () => {
    const p = buildPricing(base, [item("Build", 850_000), item("Hosting", 12_000, { billing: "monthly" }), item("Loyalty", 50_000, { kind: "discount" })], DEFAULT_TERMS);
    expect(p.groups.map((g) => [g.totalLabel, g.total])).toEqual([
      ["Total (one-off)", "$8,000.00"],
      ["Total per month", "$120.00"],
    ]);
    expect(p.groups[0].discount).toBe("-$500.00");
    expect(p.notes.join(" ")).toMatch(/not added together/);
    expect(p.notes.join(" ")).toMatch(/deposit of 50% of the one-off total \(\$4,000\.00\)/);
    expect(p.notes).toContain("Prices exclude applicable taxes.");
  });

  it("prints ranges, optional extras and half-up deposit cents", () => {
    const p = buildPricing({ ...base, pricing_type: "range", deposit_bps: 3333 }, [item("Dashboard", 1_800_000, { unit_price_max_cents: 2_400_000 }), item("Extra report", 90_000, { is_optional: true })], DEFAULT_TERMS);
    expect(p.groups[0].total).toBe("$18,000.00 – $24,000.00");
    expect(p.groups[0].optionalRows[0].description).toBe("Extra report");
    expect(p.notes.join(" ")).toMatch(/33\.33% of the final one-off total/);
    expect(percentOf(1_001, 5_000)).toBe(501);
  });
});

describe("settings snapshot", () => {
  it("falls back to defaults and reports what blocks submission", () => {
    const snap = snapshotFromRows([{ key: "business_profile", value: { company_name: "" } }]);
    expect(snap.profile.brand_colour).toBe(DEFAULT_PROFILE.brand_colour);
    expect(snap.timeZone).toBe("Africa/Lagos");
    expect(missingRequiredSettings(snap)).toEqual(["Company name", "Standard terms"]);
  });
  it("explains out-of-range numbers in plain words", () => {
    const r = proposalTermsSchema.safeParse({ ...DEFAULT_TERMS, default_validity_days: 999, revision_rounds: 1.5 });
    expect(r.success).toBe(false);
    const msgs = Object.fromEntries((r.error?.issues ?? []).map((i) => [i.path.join("."), i.message]));
    expect(msgs.default_validity_days).toBe("Must be between 1 and 180");
    expect(msgs.revision_rounds).toBe("Whole numbers only");
  });
  it("adds validity days by calendar, across month and leap-year ends", () => {
    expect(addDays("2026-12-30", 30)).toBe("2027-01-29");
    expect(addDays("2028-02-15", 14)).toBe("2028-02-29");
  });
});

describe("proposal PDF", () => {
  it("renders cover, long names, 30 line items across pages, page numbers and the draft watermark", async () => {
    const longCompany = "Ẹ̀kọ́ Integrated Logistics, Warehousing & Cold-Chain Distribution Services Limited (West Africa Regional Holdings) — invented";
    const intake: Intake = {
      ...emptyIntake(),
      company_name: longCompany,
      contact_name: "Chiamaka Ụ̀gọ́chukwu Nwáńkwọ́-Okonkwo-Adébáyọ̀",
      pricing_type: "fixed",
      tax_treatment: "exclusive",
      deposit_mode: "percent",
      deposit_bps: 5000,
      payment_terms: "deposit_balance_on_delivery",
      validity_days: 30,
      timeline_mode: "duration",
      duration_value: 8,
      duration_unit: "weeks",
      start_condition: "Work starts within 5 business days of the signed proposal and deposit.",
    };
    const lines: LineItem[] = Array.from({ length: 30 }, (_, i) => ({
      ...emptyLineItem(i % 5 === 4 ? "monthly" : "one_off"),
      description: i === 3 ? `${longCompany} — bespoke integration workstream with a very long description that must wrap` : `Service line ${i + 1}`,
      unit: "day",
      quantity_centi: 100 * ((i % 3) + 1),
      unit_price_cents: 125_000 + i * 99,
    }));
    const settings = {
      profile: { ...DEFAULT_PROFILE, company_name: "Invented Studio Ltd", address: "1 Test Road, Lagos" },
      terms: { ...DEFAULT_TERMS, standard_terms: "Invented standard terms paragraph one.\n\nParagraph two.", exclusions: "Hardware.", client_responsibilities: "Timely feedback." },
      rateCard: DEFAULT_RATE_CARD,
      timeZone: "Africa/Lagos",
      selfApproval: false,
    };
    const d = buildDocData({
      reference: "PRO-2026-0099",
      issueDateIso: "2026-12-30",
      intake,
      lineItems: lines,
      sections: [
        { key: "introduction", blocks: [{ type: "paragraph", text: "Thank you for the **conversation**." }] },
        { key: "deliverables", blocks: [{ type: "bullets", items: ["Dashboard", "Report"] }] },
        { key: "next_steps", blocks: [{ type: "paragraph", text: "Confirm and we will send an agreement." }] },
      ],
      settings,
      owner: { name: "Ada Obi (invented)", title: "Sales lead", email: "ada@invented.example" },
      logo: null,
      watermark: "DRAFT — not approved",
    });
    expect(d.validUntil).toBe("29 January 2027");

    registerPdfFonts();
    const buf = await renderToBuffer(<ProposalDocument d={d} />);
    expect(buf.subarray(0, 5).toString()).toBe("%PDF-");
    const pages = (buf.toString("latin1").match(/\/Type\s*\/Page[^s]/g) ?? []).length;
    expect(pages).toBeGreaterThanOrEqual(3);
    if (process.env.PDF_OUT) writeFileSync(process.env.PDF_OUT, buf);
  }, 60_000);
});
