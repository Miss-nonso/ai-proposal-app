import type { Metadata } from "next";
import { io } from "next/cache";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { hasRole, requireRole } from "@/lib/auth";
import { todayInTimeZone } from "@/lib/intake/dates";
import { readBaseline } from "@/lib/metrics/baseline";
import {
  type Avg,
  fmt1,
  METRIC_PERIODS,
  type MetricsFact,
  parsePeriod,
  periodRange,
  sentPerMonth,
  summarise,
  winRate,
} from "@/lib/metrics/compute";
import { createUserClient } from "@/lib/supabase/server";
import { BaselineForm } from "./baseline-form";

export const metadata: Metadata = { title: "Metrics · Proposals" };

const MONTH_FMT = (m: string) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });

function AvgCell({ a, unit }: { a: Avg; unit?: string }) {
  if (a.value === null) return <span className="text-zinc-400">—</span>;
  return (
    <span>
      {fmt1(a.value)}
      {unit ? ` ${unit}` : ""} <span className="text-xs text-zinc-500">(n={a.n})</span>
    </span>
  );
}

function Card({ title, now, n, before, help }: { title: string; now: string; n: string; before: string; help: string }) {
  return (
    <div className="rounded-xl border border-zinc-200 bg-white p-4">
      <p className="text-sm font-medium text-zinc-600">{title}</p>
      <p className="mt-1 text-2xl font-semibold text-zinc-900">{now}</p>
      <p className="text-xs text-zinc-500">{n}</p>
      <p className="mt-2 text-sm text-zinc-700">Before the app: {before}</p>
      <p className="mt-1 text-xs text-zinc-500">{help}</p>
    </div>
  );
}

async function Metrics({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireRole("manager");
  // Request-time only: the period ends today.
  await io();
  const sp = await searchParams;
  const period = parsePeriod(sp.months);
  const supabase = await createUserClient();
  const [tzRes, baseRes] = await Promise.all([
    supabase.from("app_settings").select("value").eq("key", "business_timezone").maybeSingle(),
    supabase.from("app_settings").select("value").eq("key", "baseline").maybeSingle(),
  ]);
  if (tzRes.error) throw tzRes.error;
  if (baseRes.error) throw baseRes.error;
  const timeZone = typeof tzRes.data?.value === "string" ? tzRes.data.value : "Africa/Lagos";
  const { from, to, months } = periodRange(todayInTimeZone(timeZone), period);
  const { data, error } = await supabase.rpc("metrics_facts", { p_from: from, p_to: to });
  if (error) throw error;
  const facts = (data ?? []) as MetricsFact[];
  const { months: rows, total, skippedCallDates } = summarise(facts, months);
  const baseline = readBaseline(baseRes.data?.value);
  const b = (v: number | null, unit: string) => (v === null ? "not measured" : `${fmt1(v)}${unit}`);
  const rate = winRate(total);

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">Metrics</h1>
        <p className="mt-1 text-sm text-zinc-600">
          How proposals are going compared with before the app. Test proposals are left out. Months are in {timeZone}. Each figure shows
          how many proposals it is based on (n); small numbers can mislead.
        </p>
        <nav className="mt-3 flex flex-wrap gap-2 text-sm" aria-label="Period">
          {METRIC_PERIODS.map((p) => (
            <Link
              key={p}
              href={`/metrics?months=${p}`}
              aria-current={p === period ? "page" : undefined}
              className={`rounded-md border px-3 py-1 ${p === period ? "border-zinc-900 bg-zinc-900 text-white" : "border-zinc-300 text-zinc-700 hover:bg-zinc-50"}`}
            >
              Last {p} months
            </Link>
          ))}
        </nav>
      </div>

      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" aria-label="Summary">
        <Card
          title="Hours to write one proposal"
          now={total.hoursPerProposal.value === null ? "—" : `${fmt1(total.hoursPerProposal.value)} h`}
          n={`${total.hoursPerProposal.n} sent proposal${total.hoursPerProposal.n === 1 ? "" : "s"} with a time answer`}
          before={b(baseline.hours_per_proposal, " h")}
          help="From the optional “About how long did this take?” at submission, added up over the versions until the one sent."
        />
        <Card
          title="Rounds of correction before sending"
          now={fmt1(total.correctionRounds.value)}
          n={`${total.correctionRounds.n} sent proposal${total.correctionRounds.n === 1 ? "" : "s"}`}
          before={b(baseline.correction_rounds, "")}
          help="Versions submitted before the one that was sent (returned, withdrawn or reopened)."
        />
        <Card
          title="Days from the call to sending"
          now={total.callToSendDays.value === null ? "—" : `${fmt1(total.callToSendDays.value)} days`}
          n={`${total.callToSendDays.n} sent proposal${total.callToSendDays.n === 1 ? "" : "s"} with a call date`}
          before={b(baseline.days_call_to_send, " days")}
          help="From the call date in the intake to the first time the mail server accepted the email."
        />
        <Card
          title="Proposals sent per month"
          now={fmt1(sentPerMonth(total, months.length))}
          n={`${total.sent} sent in ${months.length} months`}
          before={b(baseline.proposals_per_month, "")}
          help="Counted in the month the email was first accepted by the mail server."
        />
        <Card
          title="Win rate"
          now={rate === null ? "—" : `${rate}%`}
          n={`${total.won} won of ${total.decided} decided; ${total.stillOpen} still open`}
          before={b(baseline.win_rate_pct, "%")}
          help="Won ÷ (won + lost + no response), for proposals sent in the period."
        />
        <Card
          title="Proposals created"
          now={String(total.created)}
          n={total.removed ? `${total.removed} removed proposal${total.removed === 1 ? "" : "s"} not counted` : "No removed proposals in the period"}
          before="—"
          help="New proposals started in the period."
        />
      </section>
      {baseline.note ? <p className="text-xs text-zinc-500">Baseline: {baseline.note}</p> : null}
      {skippedCallDates > 0 ? (
        <p className="text-sm text-amber-900">
          {skippedCallDates} proposal{skippedCallDates === 1 ? " has" : "s have"} a call date after the send date and {skippedCallDates === 1 ? "is" : "are"} left
          out of “days from the call”. Check the call date in the intake.
        </p>
      ) : null}

      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-zinc-900">By month</h2>
        <div className="overflow-x-auto rounded-xl border border-zinc-200 bg-white">
          <table className="min-w-full text-sm">
            <thead className="bg-zinc-50 text-left text-xs uppercase tracking-wide text-zinc-500">
              <tr>
                <th className="px-3 py-2">Month</th>
                <th className="px-3 py-2">Created</th>
                <th className="px-3 py-2">Sent</th>
                <th className="px-3 py-2">Days call → send</th>
                <th className="px-3 py-2">Correction rounds</th>
                <th className="px-3 py-2">Hours</th>
                <th className="px-3 py-2">Won / decided</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {[...rows].reverse().map((r) => (
                <tr key={r.month}>
                  <td className="whitespace-nowrap px-3 py-2 font-medium text-zinc-900">{MONTH_FMT(r.month)}</td>
                  <td className="px-3 py-2">{r.created}</td>
                  <td className="px-3 py-2">{r.sent}</td>
                  <td className="px-3 py-2">
                    <AvgCell a={r.callToSendDays} />
                  </td>
                  <td className="px-3 py-2">
                    <AvgCell a={r.correctionRounds} />
                  </td>
                  <td className="px-3 py-2">
                    <AvgCell a={r.hoursPerProposal} unit="h" />
                  </td>
                  <td className="px-3 py-2">
                    {r.decided ? `${r.won} / ${r.decided}` : <span className="text-zinc-400">—</span>}
                    {r.stillOpen ? <span className="text-xs text-zinc-500"> ({r.stillOpen} open)</span> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {hasRole(user, "admin") ? <BaselineForm value={baseline} /> : null}
    </div>
  );
}

// Hidden for now (owner, 2027-01-01): the page answers "not found" and the header link is commented out.
// The data is still collected (time answers at submission), so turning it back on loses nothing.
const METRICS_HIDDEN = true;

export default function MetricsPage({ searchParams }: PageProps<"/metrics">) {
  if (METRICS_HIDDEN) notFound();
  return (
    <Suspense fallback={<div className="h-48 animate-pulse rounded-xl bg-zinc-100" aria-label="Loading metrics" />}>
      <Metrics searchParams={searchParams} />
    </Suspense>
  );
}
