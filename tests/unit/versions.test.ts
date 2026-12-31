import { describe, expect, it } from "vitest";
import { emptyIntake, emptyLineItem, type LineItem } from "@/lib/intake/types";
import { buildClientEmail, greetingName, priceWarnings, totalsText, versionTotals } from "@/lib/versions/content";

const item = (description: string, cents: number, extra: Partial<LineItem> = {}): LineItem => ({
  ...emptyLineItem(),
  description,
  unit_price_cents: cents,
  ...extra,
});

describe("client email", () => {
  it("follows the template, greets by greeting or first name, and signs with person and company", () => {
    const intake = { ...emptyIntake(), company_name: "Invented Ltd", contact_name: "Ada Obi", client_email: " ada@invented.example " };
    const e = buildClientEmail({ intake, reference: "PRO-2026-0001", salespersonName: "Sam Sales", companyName: "Invented Studio" });
    expect(e.subject).toBe("Proposal for Invented Ltd");
    expect(e.recipientEmail).toBe("ada@invented.example");
    expect(e.body.startsWith("Hi Ada,")).toBe(true);
    expect(e.body).toContain("attached to this email as a PDF (reference PRO-2026-0001)");
    expect(e.body.endsWith("Best regards,\n\nSam Sales\n\nInvented Studio")).toBe(true);
    expect(greetingName({ greeting_name: "Dr Obi", contact_name: "Ada Obi" })).toBe("Dr Obi");
  });
  it("never contains amounts or internal notes", () => {
    const intake = { ...emptyIntake(), company_name: "X", contact_name: "Y", client_email: "y@x.example", internal_notes: "Margin is thin" };
    const e = buildClientEmail({ intake, reference: "PRO-2026-0002", salespersonName: "S", companyName: "C" });
    expect(e.body).not.toMatch(/\$|Margin/);
  });
  it("says it is a correction and names the version it replaces when an earlier version was sent", () => {
    const intake = { ...emptyIntake(), company_name: "Invented Ltd", contact_name: "Ada Obi", client_email: "ada@invented.example", internal_notes: "secret" };
    const e = buildClientEmail({
      intake,
      reference: "PRO-2026-0003",
      salespersonName: "Sam Sales",
      companyName: "Invented Studio",
      replaces: { number: 1, sentOn: "30 December 2026" },
    });
    expect(e.subject).toBe("Corrected proposal for Invented Ltd (replaces PRO-2026-0003 version 1)");
    expect(e.body).toContain("replaces the proposal we sent on 30 December 2026 (reference PRO-2026-0003, version 1)");
    expect(e.body.endsWith("Best regards,\n\nSam Sales\n\nInvented Studio")).toBe(true);
    expect(e.body).not.toMatch(/\$|secret/);
    const plain = buildClientEmail({ intake, reference: "PRO-2026-0003", salespersonName: "S", companyName: "C", replaces: null });
    expect(plain.subject).toBe("Proposal for Invented Ltd");
  });
  it("prints the private link and the date it works until, in both the first and the correction email", () => {
    const intake = { ...emptyIntake(), company_name: "Invented Ltd", contact_name: "Ada Obi", client_email: "ada@invented.example" };
    const link = { url: "https://app.example/p/" + "a".repeat(43), until: "30 January 2027" };
    const first = buildClientEmail({ intake, reference: "PRO-2026-0004", salespersonName: "S", companyName: "C", link });
    expect(first.body).toContain(`You can also view it online here until 30 January 2027: ${link.url}`);
    expect(first.body).toContain("attached to this email as a PDF");
    const corr = buildClientEmail({ intake, reference: "PRO-2026-0004", salespersonName: "S", companyName: "C", link, replaces: { number: 1, sentOn: "1 January 2027" } });
    expect(corr.body).toContain(link.url);
    const none = buildClientEmail({ intake, reference: "PRO-2026-0004", salespersonName: "S", companyName: "C" });
    expect(none.body).not.toContain("online");
  });
});

describe("price warnings", () => {
  const rateCard = { items: [{ service: "Consulting", unit: "day", min_unit_price_cents: 80_000 }], max_discount_bps: 1500 };

  it("warns when a matching line is below the rate card minimum (units must match)", () => {
    const w = priceWarnings({ pricing_type: "fixed" }, [item("Consulting days", 60_000, { unit: "days" }), item("Consulting", 50_000, { unit: "hour" })], rateCard);
    expect(w).toHaveLength(1);
    expect(w[0].message).toMatch(/\$600\.00 per days, below the rate card minimum per day for Consulting/);
    // Salespeople see this message, and they may not read the rate card.
    expect(w[0].message).not.toContain("800");
  });

  it("warns when a discount is above the limit, per billing type, in integers", () => {
    const ok = priceWarnings({ pricing_type: "fixed" }, [item("Build", 100_000), item("Loyalty", 15_000, { kind: "discount" })], rateCard);
    expect(ok).toHaveLength(0); // exactly 15% is allowed
    const over = priceWarnings({ pricing_type: "fixed" }, [item("Build", 100_000), item("Loyalty", 15_001, { kind: "discount" })], rateCard);
    expect(over.map((x) => x.kind)).toEqual(["discount_limit"]);
    expect(over[0].message).toMatch(/above the allowed discount limit/);
    // The limit itself (15%) isn't printed; the actual discount (20%) is.
    const far = priceWarnings({ pricing_type: "fixed" }, [item("Build", 100_000), item("Loyalty", 20_000, { kind: "discount" })], rateCard);
    expect(far[0].message).toMatch(/20(\.0+)?% of/);
    expect(far[0].message).not.toMatch(/15(\.0+)?%/);
  });
});

describe("version totals", () => {
  it("keeps one-off and monthly apart", () => {
    const t = versionTotals({ pricing_type: "fixed" }, [item("Build", 850_000), item("Hosting", 12_000, { billing: "monthly" })]);
    expect(totalsText(t)).toEqual(["$8,500.00 one-off", "$120.00 per month"]);
  });
});
