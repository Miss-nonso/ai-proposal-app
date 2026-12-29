import { describe, expect, it } from "vitest";
import { todayInTimeZone } from "@/lib/intake/dates";
import { internalDomainsFrom, suggestEmailCorrection } from "@/lib/intake/email";
import { emptyIntake, emptyLineItem, type Intake, type LineItem } from "@/lib/intake/types";
import { validateIntake, type ValidationContext } from "@/lib/intake/validate";

const TODAY = "2026-12-29";

function completeIntake(over: Partial<Intake> = {}): Intake {
  return {
    ...emptyIntake(),
    company_name: "Brightwater Logistics Ltd",
    contact_name: "Amaka Obi",
    greeting_name: "Amaka",
    client_email: "amaka@brightwater.example",
    call_date: "2026-12-20",
    client_needs: "Dispatch is planned on spreadsheets, causing late deliveries.",
    project_scope: "Build a dispatch planning dashboard integrated with their existing order system.",
    goals: "Reduce late deliveries by 30% within six months.",
    recommended_services: "Discovery workshop, dashboard build, staff training.",
    deliverables: "Working dashboard, admin guide, two training sessions.",
    pricing_type: "fixed",
    tax_treatment: "exclusive",
    deposit_mode: "percent",
    deposit_bps: 5000,
    payment_terms: "deposit_balance_on_delivery",
    validity_days: 30,
    timeline_mode: "duration",
    duration_value: 8,
    duration_unit: "weeks",
    ...over,
  };
}

const priced = (over: Partial<LineItem> = {}): LineItem => ({
  ...emptyLineItem(),
  description: "Dashboard build",
  unit_price_cents: 1_250_000,
  ...over,
});

function ctx(over: Partial<ValidationContext> = {}): ValidationContext {
  return {
    today: TODAY,
    salespersonEmail: "sales@ourcompany.example",
    internalDomains: new Set(["ourcompany.example"]),
    duplicates: [],
    attachments: [],
    ...over,
  };
}

const ids = (intake: Intake, items: LineItem[], c = ctx()) => validateIntake(intake, items, c).map((i) => i.id);
const blocking = (intake: Intake, items: LineItem[], c = ctx()) =>
  validateIntake(intake, items, c).filter((i) => i.severity === "blocking").map((i) => i.id);

describe("validateIntake — complete intake", () => {
  it("has no blocking issues or confirmations", () => {
    const issues = validateIntake(completeIntake(), [priced()], ctx());
    expect(issues.filter((i) => i.severity !== "warning")).toEqual([]);
  });
});

describe("PRD test 2 — missing price and timeline", () => {
  it("blocks when price and timeline are left out, and invents nothing", () => {
    const intake = completeIntake({ timeline_mode: "", duration_value: null, duration_unit: "" });
    const result = blocking(intake, []);
    expect(result).toContain("pricing.no_items");
    expect(result).toContain("timeline.missing");
  });
});

describe("pricing edge cases", () => {
  it("blocks zero and missing prices", () => {
    expect(blocking(completeIntake(), [priced({ unit_price_cents: 0 })])).toContain("line.0.zero");
    expect(blocking(completeIntake(), [priced({ unit_price_cents: null })])).toContain("line.0.price");
  });
  it("blocks an empty line", () => {
    expect(blocking(completeIntake(), [priced(), emptyLineItem()])).toContain("line.1.empty");
  });
  it("requires both ends of a range and the right order", () => {
    const intake = completeIntake({ pricing_type: "range" });
    expect(blocking(intake, [priced()])).toContain("line.0.range_max");
    expect(blocking(intake, [priced({ unit_price_max_cents: 100 })])).toContain("line.0.range_order");
    expect(blocking(intake, [priced({ unit_price_max_cents: 2_000_000 })])).toEqual([]);
  });
  it("blocks discounts that exceed the subtotal or have nothing to apply to", () => {
    expect(blocking(completeIntake(), [priced({ unit_price_cents: 100 }), priced({ kind: "discount", unit_price_cents: 500 })])).toContain(
      "discount.exceeds.one_off",
    );
    expect(
      blocking(completeIntake(), [priced(), priced({ kind: "discount", billing: "monthly", unit_price_cents: 500 })]),
    ).toContain("discount.orphan.monthly");
  });
  it("warns that monthly and one-off totals are kept separate", () => {
    expect(ids(completeIntake(), [priced(), priced({ billing: "monthly", unit_price_cents: 50_000 })])).toContain("pricing.mixed_billing");
  });
  it("flags unstated tax, deposit and payment terms instead of assuming", () => {
    const result = blocking(completeIntake({ tax_treatment: "", deposit_mode: "", payment_terms: "" }), [priced()]);
    expect(result).toEqual(expect.arrayContaining(["tax.missing", "deposit.missing", "payment_terms.missing"]));
  });
  it("catches contradictory deposit and payment terms", () => {
    expect(blocking(completeIntake({ deposit_mode: "none", deposit_bps: null }), [priced()])).toContain(
      "payment_terms.deposit_conflict",
    );
  });
  it("blocks a line whose total would exceed $1 billion", () => {
    expect(blocking(completeIntake(), [priced({ quantity_centi: 100_000_000, unit_price_cents: 100_000_000_000 })])).toContain("line.0.too_large");
  });
  it("requires a pricing type", () => {
    expect(blocking(completeIntake({ pricing_type: "" }), [priced()])).toContain("pricing.type");
  });
});

describe("dates", () => {
  it("blocks a call date in the future", () => {
    expect(blocking(completeIntake({ call_date: "2027-01-05" }), [priced()])).toContain("call_date.future");
  });
  it("blocks a start date in the past and an end before the start", () => {
    const intake = completeIntake({ timeline_mode: "dates", start_date: "2026-12-01", end_date: "2026-11-01" });
    const result = blocking(intake, [priced()]);
    expect(result).toContain("timeline.start_past");
    expect(result).toContain("timeline.end_order");
  });
  it("accepts a conditional start with a duration and condition, and no fixed date", () => {
    const intake = completeIntake({ timeline_mode: "conditional", start_condition: "Deposit received" });
    expect(blocking(intake, [priced()])).toEqual([]);
    expect(blocking(completeIntake({ timeline_mode: "conditional", start_condition: "" }), [priced()])).toContain("timeline.condition");
  });
  it("computes today in the business timezone", () => {
    // 23:30 UTC on 31 Dec is already 1 Jan in Lagos (UTC+1).
    expect(todayInTimeZone("Africa/Lagos", new Date("2026-12-31T23:30:00Z"))).toBe("2027-01-01");
  });
});

describe("client email", () => {
  it("asks for confirmation on a likely typo, and accepts once confirmed", () => {
    const intake = completeIntake({ client_email: "amaka@gmial.com" });
    const issue = validateIntake(intake, [priced()], ctx()).find((i) => i.id === "email.confirm");
    expect(issue?.severity).toBe("confirm");
    expect(issue?.suggestion).toBe("amaka@gmail.com");
    expect(ids({ ...intake, client_email_confirmed: "amaka@gmial.com" }, [priced()])).not.toContain("email.confirm");
  });
  it("asks for confirmation when the address is the salesperson's own or internal", () => {
    expect(ids(completeIntake({ client_email: "sales@ourcompany.example" }), [priced()])).toContain("email.confirm");
    expect(ids(completeIntake({ client_email: "boss@ourcompany.example" }), [priced()])).toContain("email.confirm");
  });
  it("a confirmation for a different address does not count", () => {
    const intake = completeIntake({ client_email: "amaka@gmial.com", client_email_confirmed: "other@gmial.com" });
    expect(ids(intake, [priced()])).toContain("email.confirm");
  });
  it("blocks invalid addresses", () => {
    expect(blocking(completeIntake({ client_email: "amaka@" }), [priced()])).toContain("email.invalid");
  });
  it("suggests corrections for common domain typos only", () => {
    expect(suggestEmailCorrection("a@hotmial.com")).toBe("a@hotmail.com");
    expect(suggestEmailCorrection("a@yahooo.com")).toBe("a@yahoo.com");
    expect(suggestEmailCorrection("a@company.con")).toBe("a@company.com");
    expect(suggestEmailCorrection("a@brightwater.example")).toBeNull();
    expect(suggestEmailCorrection("a@gmail.com")).toBeNull();
  });
  it("never treats free mail providers as internal domains", () => {
    expect([...internalDomainsFrom(["me@gmail.com", "boss@ourcompany.example"])]).toEqual(["ourcompany.example"]);
  });
});

describe("attachments and duplicates", () => {
  it("never pretends an unread file was read", () => {
    const issues = validateIntake(completeIntake(), [priced()], ctx({
      attachments: [{ id: "a1", file_name: "scan.pdf", status: "not_read", status_reason: "the file is password-protected", is_internal: false, sensitive_terms: [] }],
    }));
    const issue = issues.find((i) => i.id === "att.a1.not_read");
    expect(issue?.message).toMatch(/NOT read: the file is password-protected/);
  });
  it("blocks while a file is still being checked", () => {
    expect(blocking(completeIntake(), [priced()], ctx({
      attachments: [{ id: "a2", file_name: "notes.pdf", status: "pending", status_reason: null, is_internal: false, sensitive_terms: [] }],
    }))).toContain("att.a2.pending");
  });
  it("warns when a file mentions margins and is not internal-only", () => {
    const warn = (internal: boolean) => ids(completeIntake(), [priced()], ctx({
      attachments: [{ id: "a3", file_name: "costing.docx", status: "read", status_reason: null, is_internal: internal, sensitive_terms: ["margin"] }],
    }));
    expect(warn(false)).toContain("att.a3.sensitive");
    expect(warn(true)).not.toContain("att.a3.sensitive");
  });
  it("warns about an open proposal for the same company", () => {
    expect(ids(completeIntake(), [priced()], ctx({ duplicates: [{ reference: "PRO-2026-0001", owner_name: "Ada", status: "draft" }] }))).toContain(
      "duplicate.company",
    );
  });
});
