import { describe, expect, it } from "vitest";
import { isSimulatedFailure, simulatedFailureMessage } from "@/lib/errors/simulated";
import { failureSwitchState } from "@/lib/failure-switch";
import { ageInDays, applyFilters, nextAction, parseFilters, type RegisterRow } from "@/lib/register/filter";

const row = (over: Partial<RegisterRow>): RegisterRow => ({
  id: crypto.randomUUID(),
  reference: "PRO-2026-0001",
  company: "Invented Ltd",
  status: "draft",
  isTest: false,
  ownerId: "11111111-1111-4111-8111-111111111111",
  ownerName: "Sam Sales",
  createdAt: "2026-12-01T10:00:00Z",
  updatedAt: "2026-12-01T10:00:00Z",
  version: null,
  totals: [],
  totalsFrozen: false,
  outcome: null,
  outcomeReason: null,
  followUpOn: null,
  firstSentAt: null,
  ...over,
});

const oneOff = (cents: number) => ({ billing: "one_off" as const, label: "one-off", total_cents: cents, total_max_cents: null });
const monthly = (cents: number) => ({ billing: "monthly" as const, label: "per month", total_cents: cents, total_max_cents: null });
const TODAY = "2026-12-30";

describe("register filters", () => {
  const rows = [
    row({ reference: "PRO-2026-0001", company: "Harbourline Physio (invented)", status: "draft", totals: [oneOff(850_000), monthly(12_000)], updatedAt: "2026-12-29T10:00:00Z" }),
    row({ reference: "PRO-2026-0002", company: "Lagoon Bakery (invented)", status: "awaiting_approval", version: { number: 1, state: "in_review", submittedAt: "2026-12-20T00:00:00Z" }, totals: [oneOff(120_000)], createdAt: "2026-11-01T00:00:00Z" }),
    row({ reference: "PRO-2026-0003", company: "Old Client (invented)", status: "archived" }),
    row({ reference: "PRO-2026-0004", company: "Repeat Co (invented)", status: "changes_requested", isTest: true, ownerId: "22222222-2222-4222-8222-222222222222", version: { number: 3, state: "changes_requested", submittedAt: "2026-12-28T00:00:00Z" }, totals: [monthly(50_000)] }),
  ];
  const run = (sp: Record<string, string>) => applyFilters(rows, parseFilters(sp).filters, TODAY).map((r) => r.reference);

  it("hides archived unless asked, and searches client or reference case-insensitively", () => {
    expect(run({})).not.toContain("PRO-2026-0003");
    expect(run({ status: "archived" })).toEqual(["PRO-2026-0003"]);
    expect(run({ q: "harbour" })).toEqual(["PRO-2026-0001"]);
    expect(run({ q: "pro-2026-0002" })).toEqual(["PRO-2026-0002"]);
  });

  it("filters amounts within one billing type only (never added together)", () => {
    // 8,500 one-off + 120 monthly must not count as 8,620.
    expect(run({ min: "8,600" })).toEqual([]);
    expect(run({ min: "8500" })).toEqual(["PRO-2026-0001"]);
    expect(run({ billing: "monthly", min: "100" })).toEqual(["PRO-2026-0001", "PRO-2026-0004"]); // recently updated first
    expect(run({ billing: "monthly", max: "200" })).toEqual(["PRO-2026-0001"]);
  });

  it("reports an unreadable amount instead of guessing", () => {
    const p = parseFilters({ min: "5k" });
    expect(p.filters.minCents).toBeNull();
    expect(p.problems[0]).toMatch(/Minimum amount isn’t a valid amount/);
  });

  it("filters by owner, version, age, next action and test flag", () => {
    expect(run({ owner: "22222222-2222-4222-8222-222222222222" })).toEqual(["PRO-2026-0004"]);
    expect(run({ version: "none" })).toEqual(["PRO-2026-0001"]);
    expect(run({ version: "one" })).toEqual(["PRO-2026-0002"]);
    expect(run({ version: "several" })).toEqual(["PRO-2026-0004"]);
    expect(run({ older: "30" })).toEqual(["PRO-2026-0002"]);
    expect(run({ action: "decide" })).toEqual(["PRO-2026-0002"]);
    expect(run({ tests: "hide" })).not.toContain("PRO-2026-0004");
  });

  it("ignores unknown values rather than failing", () => {
    const f = parseFilters({ status: "drop table", owner: "not-a-uuid", older: "3", sort: "x" }).filters;
    expect(f).toMatchObject({ status: "", owner: "", olderThanDays: null, sort: "updated" });
  });

  it("sorts by amount within the chosen billing type", () => {
    expect(run({ sort: "amount" })).toEqual(["PRO-2026-0001", "PRO-2026-0002", "PRO-2026-0004"]);
  });

  it("derives next action and age from code", () => {
    expect(nextAction("awaiting_approval")).toMatchObject({ key: "decide", who: "manager" });
    expect(nextAction("changes_requested").key).toBe("revise");
    expect(nextAction("archived").key).toBe("none");
    expect(ageInDays("2026-12-30T23:00:00Z", TODAY)).toBe(0);
    expect(ageInDays("2026-12-01T00:00:00Z", TODAY)).toBe(29);
  });
});

describe("failure switch", () => {
  const now = new Date("2026-12-30T12:00:00Z");
  it("is on only while the expiry is in the future", () => {
    expect(failureSwitchState({ targets: ["ai"], expires_at: "2026-12-30T12:10:00Z" }, now)).toEqual({ active: true, targets: ["ai"], expiresAt: "2026-12-30T12:10:00Z" });
    expect(failureSwitchState({ targets: ["ai"], expires_at: "2026-12-30T11:59:59Z" }, now).active).toBe(false);
    expect(failureSwitchState({ targets: [], expires_at: null }, now).active).toBe(false);
    expect(failureSwitchState(null, now).active).toBe(false);
  });

  it("turns database failures into specific messages", () => {
    const pg = (message: string, code = "P0001") => ({ message, code });
    expect(simulatedFailureMessage(pg("Simulated failure: AI generation (failure switch is on)", "PX503"))).toMatch(/^AI generation failed .* Nothing was saved or charged\. Try again once it’s off\.$/);
    expect(simulatedFailureMessage(new Error("Simulated failure: PDF creation (failure switch is on)"))).toMatch(/PDF could not be created/);
    expect(simulatedFailureMessage(pg("Simulated failure: approval saving (failure switch is on)"))).toMatch(/decision could not be saved/);
    expect(simulatedFailureMessage(pg("Simulated failure: event logging (failure switch is on)"))).toMatch(/could not be written to the log .* not carried out/);
    expect(simulatedFailureMessage(pg("duplicate key value"))).toBeNull();
    expect(isSimulatedFailure(pg("something else", "PX503"))).toBe(true);
  });
});

describe("register outcomes and follow-ups", () => {
  const sent = (over: Partial<RegisterRow>) => row({ status: "accepted_by_provider", ...over });
  const rows = [
    sent({ reference: "PRO-2026-0101", outcome: "won" }),
    sent({ reference: "PRO-2026-0102", outcome: "lost", outcomeReason: "price" }),
    sent({ reference: "PRO-2026-0103", outcome: "no_response", outcomeReason: "went_quiet", followUpOn: "2026-12-29" }),
    sent({ reference: "PRO-2026-0104", followUpOn: "2026-12-30" }),
    sent({ reference: "PRO-2026-0105", followUpOn: "2026-12-31" }),
    row({ reference: "PRO-2026-0106", status: "draft" }),
  ];
  const refs = (sp: Record<string, string>) => applyFilters(rows, parseFilters(sp).filters, TODAY).map((r) => r.reference).sort();

  it("filters by outcome, and 'open' means sent with no outcome yet", () => {
    expect(refs({ outcome: "won" })).toEqual(["PRO-2026-0101"]);
    expect(refs({ outcome: "no_response" })).toEqual(["PRO-2026-0103"]);
    expect(refs({ outcome: "open" })).toEqual(["PRO-2026-0104", "PRO-2026-0105"]);
    expect(parseFilters({ outcome: "maybe" }).filters.outcome).toBe("");
  });

  it("shows follow-ups due today or overdue, never for won or lost", () => {
    expect(refs({ due: "1" })).toEqual(["PRO-2026-0103", "PRO-2026-0104"]);
  });

  it("has nothing to do once a proposal is won or lost", () => {
    expect(nextAction("accepted_by_provider", "won").key).toBe("none");
    expect(nextAction("accepted_by_provider", "lost").key).toBe("none");
    expect(nextAction("accepted_by_provider", "no_response").key).toBe("follow_up");
    expect(nextAction("accepted_by_provider").key).toBe("follow_up");
    expect(refs({ action: "follow_up" })).toEqual(["PRO-2026-0103", "PRO-2026-0104", "PRO-2026-0105"]);
  });
});
