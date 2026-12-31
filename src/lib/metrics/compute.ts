/**
 * Metrics against the baseline (Checkpoint 4.3). Pure functions over the facts the database returns
 * (metrics_facts: dates, counts, outcome and time answers only — no names, emails or amounts).
 *
 * Months are business-time-zone months (the database already converts the dates). Each measure carries how many
 * proposals it is based on, so a small sample is visible. Removed proposals are counted apart and left out of
 * every measure.
 */
import { daysBetween } from "@/lib/intake/dates";

export type MetricsFact = {
  proposal_id: string;
  created_on: string; // YYYY-MM-DD, business time zone
  call_date: string | null;
  first_sent_on: string | null;
  versions_before_send: number | null;
  outcome: string | null;
  effort_minutes: number | null;
  removed: boolean;
};

/** An average with the number of proposals behind it (null when there are none). */
export type Avg = { value: number | null; n: number };

export type MonthMetrics = {
  month: string; // YYYY-MM
  created: number;
  sent: number;
  callToSendDays: Avg;
  correctionRounds: Avg;
  hoursPerProposal: Avg;
  /** Of the proposals first sent this month: decided outcomes and wins. */
  won: number;
  decided: number;
  stillOpen: number;
  removed: number;
};

export type MetricsSummary = { months: MonthMetrics[]; total: Omit<MonthMetrics, "month">; skippedCallDates: number };

export const METRIC_PERIODS = [3, 6, 12, 24] as const;
export type MetricPeriod = (typeof METRIC_PERIODS)[number];

export function parsePeriod(raw: string | string[] | undefined): MetricPeriod {
  const n = Number.parseInt(typeof raw === "string" ? raw : "", 10);
  return (METRIC_PERIODS as readonly number[]).includes(n) ? (n as MetricPeriod) : 12;
}

/** The first day of the month `count - 1` months before today's month, and today (both YYYY-MM-DD). */
export function periodRange(today: string, count: number): { from: string; to: string; months: string[] } {
  const [y, m] = today.split("-").map(Number);
  const months: string[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    months.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
  }
  return { from: `${months[0]}-01`, to: today, months };
}

function avg(values: number[]): Avg {
  if (values.length === 0) return { value: null, n: 0 };
  return { value: values.reduce((a, b) => a + b, 0) / values.length, n: values.length };
}

const DECIDED = new Set(["won", "lost", "no_response"]);

function measure(facts: MetricsFact[], month: (d: string) => boolean) {
  const kept = facts.filter((f) => !f.removed);
  const sent = kept.filter((f) => f.first_sent_on !== null && month(f.first_sent_on));
  const callDays: number[] = [];
  let skipped = 0;
  for (const f of sent) {
    if (!f.call_date) continue;
    const d = daysBetween(f.call_date, f.first_sent_on!);
    // A call dated after the send is a data mistake: left out, and counted so it can be fixed.
    if (d < 0) skipped++;
    else callDays.push(d);
  }
  const decided = sent.filter((f) => f.outcome !== null && DECIDED.has(f.outcome));
  return {
    m: {
      created: kept.filter((f) => month(f.created_on)).length,
      sent: sent.length,
      callToSendDays: avg(callDays),
      correctionRounds: avg(sent.filter((f) => f.versions_before_send !== null).map((f) => f.versions_before_send!)),
      hoursPerProposal: avg(sent.filter((f) => f.effort_minutes !== null && f.effort_minutes > 0).map((f) => f.effort_minutes! / 60)),
      won: decided.filter((f) => f.outcome === "won").length,
      decided: decided.length,
      stillOpen: sent.length - decided.length,
      removed: facts.filter((f) => f.removed && month(f.created_on)).length,
    },
    skipped,
  };
}

export function summarise(facts: MetricsFact[], months: string[]): MetricsSummary {
  const set = new Set(months);
  const rows = months.map((month) => ({ month, ...measure(facts, (d) => d.slice(0, 7) === month).m }));
  const all = measure(facts, (d) => set.has(d.slice(0, 7)));
  return { months: rows, total: all.m, skippedCallDates: all.skipped };
}

/** Win rate as a whole percentage, or null when nothing is decided yet. */
export function winRate(m: Pick<MonthMetrics, "won" | "decided">): number | null {
  return m.decided === 0 ? null : Math.round((m.won / m.decided) * 100);
}

/** Sent proposals per month over the period (the baseline's "proposals per month"). */
export function sentPerMonth(total: Pick<MonthMetrics, "sent">, monthCount: number): number {
  return monthCount === 0 ? 0 : total.sent / monthCount;
}

export function fmt1(v: number | null): string {
  if (v === null) return "—";
  return (Math.round(v * 10) / 10).toLocaleString("en-GB", { maximumFractionDigits: 1 });
}
