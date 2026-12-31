/**
 * AI spending summaries for the admin page. Counted the same way as the daily
 * ceiling in the database (ai_spent_today_micro_usd): finished runs at their
 * real cost, unfinished ("reserved") runs at their reservation.
 */

export type AiRunRow = {
  proposal_id: string;
  actor_id: string;
  status: string;
  reserved_micro_usd: number | null;
  cost_micro_usd: number | null;
  created_at: string;
};

export type CostLine = { key: string; micro: number; runs: number };

export function runCostMicro(r: AiRunRow): number {
  return r.status === "reserved" ? Number(r.reserved_micro_usd ?? 0) : Number(r.cost_micro_usd ?? 0);
}

/** YYYY-MM-DD of an instant in the given time zone. */
export function dayInTimeZone(iso: string, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(iso));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function group(rows: AiRunRow[], keyOf: (r: AiRunRow) => string): CostLine[] {
  const m = new Map<string, CostLine>();
  for (const r of rows) {
    const k = keyOf(r);
    const line = m.get(k) ?? { key: k, micro: 0, runs: 0 };
    line.micro += runCostMicro(r);
    line.runs += 1;
    m.set(k, line);
  }
  return [...m.values()];
}

export function summariseAiCost(rows: AiRunRow[], timeZone: string) {
  const byDay = group(rows, (r) => dayInTimeZone(r.created_at, timeZone)).sort((a, b) => b.key.localeCompare(a.key));
  const byProposal = group(rows, (r) => r.proposal_id).sort((a, b) => b.micro - a.micro);
  const byUser = group(rows, (r) => r.actor_id).sort((a, b) => b.micro - a.micro);
  const total = rows.reduce((s, r) => s + runCostMicro(r), 0);
  return { byDay, byProposal, byUser, total, runs: rows.length };
}
