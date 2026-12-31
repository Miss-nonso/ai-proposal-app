import { describe, expect, it } from "vitest";
import { readBaseline } from "@/lib/metrics/baseline";
import { type MetricsFact, parsePeriod, periodRange, sentPerMonth, summarise, winRate } from "@/lib/metrics/compute";
import { parseHours } from "@/lib/metrics/effort";
import { applyFilters, parseFilters, type RegisterRow } from "@/lib/register/filter";

const fact = (over: Partial<MetricsFact>): MetricsFact => ({
  proposal_id: crypto.randomUUID(),
  created_on: "2026-11-03",
  call_date: null,
  first_sent_on: null,
  versions_before_send: null,
  outcome: null,
  effort_minutes: null,
  removed: false,
  ...over,
});

describe("metrics period", () => {
  it("covers whole months back from today's month, across a year end", () => {
    expect(periodRange("2027-01-15", 3)).toEqual({ from: "2026-11-01", to: "2027-01-15", months: ["2026-11", "2026-12", "2027-01"] });
  });
  it("accepts only the listed periods", () => {
    expect(parsePeriod("6")).toBe(6);
    expect(parsePeriod("7")).toBe(12);
    expect(parsePeriod(undefined)).toBe(12);
  });
});

describe("metrics summary", () => {
  const months = ["2026-11", "2026-12"];
  const facts = [
    // Sent in November: call 10 days before, 1 earlier version, 3 h, won.
    fact({ created_on: "2026-11-01", call_date: "2026-10-28", first_sent_on: "2026-11-07", versions_before_send: 1, effort_minutes: 180, outcome: "won" }),
    // Sent in December: call 4 days before, no earlier version, no time answer, lost.
    fact({ created_on: "2026-11-20", call_date: "2026-12-01", first_sent_on: "2026-12-05", versions_before_send: 0, outcome: "lost" }),
    // Sent in December, no call date, no outcome yet; 1.5 h.
    fact({ created_on: "2026-12-02", first_sent_on: "2026-12-10", versions_before_send: 2, effort_minutes: 90 }),
    // Call date after the send: a data mistake, left out of "days" and counted.
    fact({ created_on: "2026-12-03", call_date: "2026-12-20", first_sent_on: "2026-12-12", versions_before_send: 0 }),
    // Not sent yet.
    fact({ created_on: "2026-12-15" }),
    // Removed: counted apart, never in a measure.
    fact({ created_on: "2026-12-16", first_sent_on: "2026-12-17", versions_before_send: 5, effort_minutes: 6000, outcome: "won", removed: true }),
  ];
  const s = summarise(facts, months);

  it("counts created and sent by month, leaving removed ones out", () => {
    expect(s.months.map((m) => [m.month, m.created, m.sent, m.removed])).toEqual([
      ["2026-11", 2, 1, 0],
      ["2026-12", 3, 3, 1],
    ]);
    expect(s.total.created).toBe(5);
    expect(s.total.sent).toBe(4);
  });
  it("averages each measure with how many proposals it is based on", () => {
    expect(s.total.callToSendDays).toEqual({ value: 7, n: 2 });
    expect(s.total.correctionRounds).toEqual({ value: 0.75, n: 4 });
    expect(s.total.hoursPerProposal).toEqual({ value: 2.25, n: 2 });
    expect(s.skippedCallDates).toBe(1);
  });
  it("win rate uses decided outcomes only; open ones are shown apart", () => {
    expect([s.total.won, s.total.decided, s.total.stillOpen]).toEqual([1, 2, 2]);
    expect(winRate(s.total)).toBe(50);
    expect(winRate({ won: 0, decided: 0 })).toBeNull();
    expect(sentPerMonth(s.total, 2)).toBe(2);
  });
  it("shows nothing rather than zero when there is no data", () => {
    const empty = summarise([], months);
    expect(empty.total.callToSendDays).toEqual({ value: null, n: 0 });
    expect(empty.total.hoursPerProposal.value).toBeNull();
  });
});

describe("time answer at submission", () => {
  it("reads hours, empty means no answer, and refuses nonsense", () => {
    expect(parseHours("")).toEqual({ ok: true, minutes: null });
    expect(parseHours(" 3 ")).toEqual({ ok: true, minutes: 180 });
    expect(parseHours("1,5")).toEqual({ ok: true, minutes: 90 });
    expect(parseHours("0.05").ok).toBe(false);
    expect(parseHours("201").ok).toBe(false);
    expect(parseHours("three").ok).toBe(false);
    expect(parseHours("-2").ok).toBe(false);
  });
});

describe("baseline setting", () => {
  it("reads stored numbers and treats anything malformed as not measured", () => {
    expect(readBaseline({ hours_per_proposal: 6.5, note: "Owner estimate" }).hours_per_proposal).toBe(6.5);
    expect(readBaseline({ hours_per_proposal: "six" }).hours_per_proposal).toBeNull();
    expect(readBaseline(null).win_rate_pct).toBeNull();
  });
});

describe("register date filter", () => {
  const row = (over: Partial<RegisterRow>): RegisterRow => ({
    id: crypto.randomUUID(),
    reference: "PRO-2026-0001",
    company: "Invented Ltd",
    status: "accepted_by_provider",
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
  const rows = [
    row({ reference: "A", createdAt: "2026-11-30T23:30:00Z", firstSentAt: "2026-12-10T09:00:00Z" }), // 1 Dec in Lagos (UTC+1)
    row({ reference: "B", createdAt: "2026-12-20T10:00:00Z", firstSentAt: null }),
    row({ reference: "C", createdAt: "2026-10-05T10:00:00Z", firstSentAt: "2026-12-31T23:30:00Z" }), // 1 Jan in Lagos
  ];
  const run = (sp: Record<string, string>) =>
    applyFilters(rows, parseFilters(sp).filters, "2027-01-02", "Africa/Lagos").map((r) => r.reference).sort();

  it("filters by the created date in the business time zone, both ends included", () => {
    expect(run({ from: "2026-12-01", to: "2026-12-20" })).toEqual(["A", "B"]);
    expect(run({ to: "2026-11-30" })).toEqual(["C"]);
  });
  it("filters by the first-sent date and leaves out proposals never sent", () => {
    expect(run({ datefield: "sent", from: "2026-12-01", to: "2026-12-31" })).toEqual(["A"]);
    expect(run({ datefield: "sent", from: "2027-01-01" })).toEqual(["C"]);
  });
  it("ignores bad or backwards dates and says so", () => {
    const bad = parseFilters({ from: "2026-02-30" });
    expect(bad.filters.from).toBeNull();
    expect(bad.problems[0]).toMatch(/isn’t a valid date/);
    const back = parseFilters({ from: "2026-12-10", to: "2026-12-01" });
    expect([back.filters.from, back.filters.to]).toEqual([null, null]);
    expect(back.problems[0]).toMatch(/after the “to” date/);
  });
});
