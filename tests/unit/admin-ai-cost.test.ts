import { describe, expect, it } from "vitest";
import { dayInTimeZone, runCostMicro, summariseAiCost, type AiRunRow } from "@/lib/admin/ai-cost";

const row = (p: Partial<AiRunRow>): AiRunRow => ({
  proposal_id: "p1",
  actor_id: "u1",
  status: "succeeded",
  reserved_micro_usd: 50_000,
  cost_micro_usd: 12_000,
  created_at: "2026-12-30T10:00:00Z",
  ...p,
});

describe("AI cost summary", () => {
  it("counts finished runs at cost and unfinished ones at their reservation, like the daily ceiling", () => {
    expect(runCostMicro(row({}))).toBe(12_000);
    expect(runCostMicro(row({ status: "reserved", cost_micro_usd: null }))).toBe(50_000);
    expect(runCostMicro(row({ status: "failed", cost_micro_usd: null }))).toBe(0);
  });

  it("puts a run on the business day, not the UTC day", () => {
    // 23:30 UTC on 30 Dec is 00:30 on 31 Dec in Lagos (UTC+1).
    expect(dayInTimeZone("2026-12-30T23:30:00Z", "Africa/Lagos")).toBe("2026-12-31");
    expect(dayInTimeZone("2026-12-30T23:30:00Z", "UTC")).toBe("2026-12-30");
  });

  it("groups by day (newest first), proposal and user (largest first)", () => {
    const s = summariseAiCost(
      [
        row({}),
        row({ proposal_id: "p2", actor_id: "u2", cost_micro_usd: 30_000, created_at: "2026-12-31T09:00:00Z" }),
        row({ proposal_id: "p2", status: "reserved", created_at: "2026-12-31T09:05:00Z" }),
      ],
      "Africa/Lagos",
    );
    expect(s.total).toBe(92_000);
    expect(s.runs).toBe(3);
    expect(s.byDay).toEqual([
      { key: "2026-12-31", micro: 80_000, runs: 2 },
      { key: "2026-12-30", micro: 12_000, runs: 1 },
    ]);
    expect(s.byProposal[0]).toEqual({ key: "p2", micro: 80_000, runs: 2 });
    expect(s.byUser.map((u) => u.key)).toEqual(["u1", "u2"]);
  });
});
