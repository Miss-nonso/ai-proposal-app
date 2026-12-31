import Link from "next/link";
import { Suspense } from "react";
import { hasRole, requireUserWithClient } from "@/lib/auth";
import { todayInTimeZone } from "@/lib/intake/dates";
import { STATUS_LABELS, VERSION_STATE_LABELS } from "@/lib/proposals/status";
import {
  ageInDays,
  applyFilters,
  hasActiveFilters,
  NEXT_ACTION_LABELS,
  nextAction,
  parseFilters,
  STATUS_FILTERS,
  type RegisterFilters,
  type StatusFilter,
} from "@/lib/register/filter";
import { loadRegister, REGISTER_LIMIT } from "@/lib/register/load";
import { followUpDue, OUTCOME_LABELS, OUTCOMES, outcomeText } from "@/lib/proposals/outcome";
import { totalsText } from "@/lib/versions/content";
import { EVENT_PERIODS } from "@/lib/export/rows";
import { createProposal } from "./proposals/actions";

const ERRORS: Record<string, string> = {
  create_failed: "The proposal could not be created. Try again.",
  create_failed_simulated:
    "The proposal could not be created because the failure switch is on (testing) and the action could not be logged. Nothing changed. Try again once it’s off.",
  not_salesperson: "Only salespeople can create proposals.",
};

const STATUS_FILTER_LABELS: Record<StatusFilter, string> = {
  needs_information: "Needs information",
  draft: "Draft",
  awaiting_approval: "In review",
  changes_requested: "Changes requested",
  approved: "Approved",
  sent: "Sent",
  needs_attention: "Needs attention",
  expired: "Expired",
  archived: "Archived",
};

const field = "w-full rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-sm";
const labelCls = "block text-xs font-medium text-zinc-600";

function statusTone(status: string): string {
  if (status === "approved" || status === "accepted_by_provider" || status === "delivered") return "bg-emerald-100 text-emerald-800";
  if (status === "awaiting_approval") return "bg-sky-100 text-sky-800";
  if (status === "changes_requested" || status === "needs_information") return "bg-amber-100 text-amber-900";
  if (status === "bounced" || status === "delivery_not_confirmed" || status === "expired") return "bg-red-100 text-red-800";
  return "bg-zinc-100 text-zinc-700";
}

function outcomeTone(outcome: string): string {
  if (outcome === "won") return "text-emerald-700";
  if (outcome === "lost") return "text-red-700";
  return "text-zinc-600";
}

function centsInput(c: number | null): string {
  return c === null ? "" : (c / 100).toFixed(2);
}

function Filters({ f, owners, showOwner }: { f: RegisterFilters; owners: Array<[string, string]>; showOwner: boolean }) {
  return (
    <form method="get" className="grid gap-3 border-b border-zinc-100 px-5 py-4 sm:grid-cols-2 lg:grid-cols-4" aria-label="Filter the register">
      <div className="sm:col-span-2">
        <label htmlFor="r-q" className={labelCls}>
          Client or reference
        </label>
        <input id="r-q" name="q" defaultValue={f.q} maxLength={100} placeholder="e.g. Harbourline or PRO-2026-0005" className={field} />
      </div>
      <div>
        <label htmlFor="r-status" className={labelCls}>
          Status
        </label>
        <select id="r-status" name="status" defaultValue={f.status} className={field}>
          <option value="">Any (not archived)</option>
          {STATUS_FILTERS.map((s) => (
            <option key={s} value={s}>
              {STATUS_FILTER_LABELS[s]}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label htmlFor="r-action" className={labelCls}>
          Next action
        </label>
        <select id="r-action" name="action" defaultValue={f.action} className={field}>
          <option value="">Any</option>
          {Object.entries(NEXT_ACTION_LABELS)
            .filter(([k]) => k !== "none")
            .map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
        </select>
      </div>
      <div>
        <label htmlFor="r-outcome" className={labelCls}>
          Outcome
        </label>
        <select id="r-outcome" name="outcome" defaultValue={f.outcome} className={field}>
          <option value="">Any</option>
          <option value="open">Sent, no outcome yet</option>
          {OUTCOMES.map((o) => (
            <option key={o} value={o}>
              {OUTCOME_LABELS[o]}
            </option>
          ))}
        </select>
      </div>
      {showOwner ? (
        <div>
          <label htmlFor="r-owner" className={labelCls}>
            Owner
          </label>
          <select id="r-owner" name="owner" defaultValue={f.owner} className={field}>
            <option value="">Anyone</option>
            {owners.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </div>
      ) : null}
      <div>
        <span className={labelCls}>Amount (USD)</span>
        <div className="flex gap-1.5">
          <label htmlFor="r-billing" className="sr-only">
            Billing type
          </label>
          <select id="r-billing" name="billing" defaultValue={f.billing} className={`${field} w-auto`}>
            <option value="one_off">One-off</option>
            <option value="monthly">Monthly</option>
          </select>
          <label htmlFor="r-min" className="sr-only">
            Minimum
          </label>
          <input id="r-min" name="min" inputMode="decimal" defaultValue={centsInput(f.minCents)} placeholder="min" className={field} />
          <label htmlFor="r-max" className="sr-only">
            Maximum
          </label>
          <input id="r-max" name="max" inputMode="decimal" defaultValue={centsInput(f.maxCents)} placeholder="max" className={field} />
        </div>
      </div>
      <div>
        <label htmlFor="r-version" className={labelCls}>
          Version
        </label>
        <select id="r-version" name="version" defaultValue={f.version} className={field}>
          <option value="">Any</option>
          <option value="none">Not submitted yet</option>
          <option value="one">Version 1</option>
          <option value="several">Version 2 or later</option>
        </select>
      </div>
      <div>
        <label htmlFor="r-older" className={labelCls}>
          Age
        </label>
        <select id="r-older" name="older" defaultValue={f.olderThanDays?.toString() ?? ""} className={field}>
          <option value="">Any</option>
          {[7, 14, 30, 90].map((d) => (
            <option key={d} value={d}>
              Older than {d} days
            </option>
          ))}
        </select>
      </div>
      <fieldset className="sm:col-span-2">
        <legend className={labelCls}>Created or first sent between</legend>
        <div className="flex flex-wrap items-center gap-2">
          <select name="datefield" defaultValue={f.dateField} aria-label="Which date" className={`${field} w-auto`}>
            <option value="created">Created</option>
            <option value="sent">First sent</option>
          </select>
          <label className="sr-only" htmlFor="r-from">
            From
          </label>
          <input id="r-from" type="date" name="from" defaultValue={f.from ?? ""} className={`${field} w-auto`} />
          <span className="text-sm text-zinc-500">to</span>
          <label className="sr-only" htmlFor="r-to">
            To
          </label>
          <input id="r-to" type="date" name="to" defaultValue={f.to ?? ""} className={`${field} w-auto`} />
        </div>
      </fieldset>
      <div>
        <label htmlFor="r-sort" className={labelCls}>
          Sort
        </label>
        <select id="r-sort" name="sort" defaultValue={f.sort} className={field}>
          <option value="updated">Recently updated</option>
          <option value="oldest">Oldest first</option>
          <option value="amount">Largest amount (chosen billing)</option>
        </select>
      </div>
      <div className="flex flex-wrap items-end gap-3 sm:col-span-2 lg:col-span-4">
        <label className="flex items-center gap-1.5 text-sm text-zinc-700">
          <input type="checkbox" name="tests" value="hide" defaultChecked={f.hideTests} className="h-4 w-4 rounded border-zinc-300" />
          Hide test proposals
        </label>
        <label className="flex items-center gap-1.5 text-sm text-zinc-700">
          <input type="checkbox" name="due" value="1" defaultChecked={f.followUpDue} className="h-4 w-4 rounded border-zinc-300" />
          Follow-up due
        </label>
        <button type="submit" className="rounded-md bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-zinc-700">
          Apply
        </button>
        {hasActiveFilters(f) ? (
          <Link href="/" className="text-sm text-zinc-600 underline hover:text-zinc-900">
            Clear filters
          </Link>
        ) : null}
      </div>
    </form>
  );
}

/** The register filters only (not error banners), for the export link. */
function exportQuery(sp: Record<string, string | string[] | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(sp)) {
    if (k === "error" || k === "ref" || typeof v !== "string" || !v) continue;
    q.set(k, v);
  }
  const s = q.toString();
  return s ? `?${s}` : "";
}

/** CSV exports for managers and admins. Each export is logged before the file is served. */
function Exports({ query, hasFilters }: { query: string; hasFilters: boolean }) {
  return (
    <div className="flex flex-wrap items-end gap-x-6 gap-y-3 px-5 pt-3 text-sm">
      <a href={`/api/export/register${query}`} className="rounded-md border border-zinc-300 bg-white px-3 py-1.5 font-medium text-zinc-800 hover:bg-zinc-50">
        Export register (CSV){hasFilters ? " – filtered" : ""}
      </a>
      <form method="get" action="/api/export/events" className="flex flex-wrap items-end gap-2">
        <div>
          <label htmlFor="x-days" className={labelCls}>
            Event log period
          </label>
          <select id="x-days" name="days" defaultValue="30" className={field}>
            {EVENT_PERIODS.map((d) => (
              <option key={d} value={d}>
                Last {d} days
              </option>
            ))}
          </select>
        </div>
        <button type="submit" className="rounded-md border border-zinc-300 bg-white px-3 py-1.5 font-medium text-zinc-800 hover:bg-zinc-50">
          Export event log (CSV)
        </button>
      </form>
      <p className="w-full text-xs text-zinc-500">Exports are recorded in the event log. Spreadsheet formulas in the data are shown as text.</p>
    </div>
  );
}

async function Home({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { user, supabase } = await requireUserWithClient();
  const sp = await searchParams;
  const errorKey = typeof sp.error === "string" ? sp.error : null;
  const ref = typeof sp.ref === "string" && /^ERR-[A-Z0-9]{6,12}$/.test(sp.ref) ? sp.ref : null;

  const [{ rows, capped }, { data: tz, error: tzErr }] = await Promise.all([
    loadRegister(supabase),
    supabase.from("app_settings").select("value").eq("key", "business_timezone").maybeSingle(),
  ]);
  if (tzErr) throw tzErr;
  const timeZone = typeof tz?.value === "string" ? tz.value : "Africa/Lagos";
  const today = todayInTimeZone(timeZone);
  const canCreate = hasRole(user, "salesperson");
  const { filters, problems } = parseFilters(sp);
  const shown = applyFilters(rows, filters, today, timeZone);
  const owners = [...new Map(rows.map((r) => [r.ownerId, r.ownerName])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  const fmt = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { timeZone, dateStyle: "medium" });
  // Follow-up dates are calendar dates in the business time zone already.
  const fmtDay = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "short" });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">Proposal register</h1>
          <p className="mt-1 text-sm text-zinc-600">
            {hasRole(user, "manager") ? "Every proposal" : "Your proposals"}, with status, latest version, amount and what happens next.
          </p>
        </div>
        {canCreate ? (
          <form action={createProposal} className="flex items-center gap-3">
            <label className="flex items-center gap-1.5 text-sm text-zinc-700">
              <input type="checkbox" name="is_test" className="h-4 w-4 rounded border-zinc-300" />
              Test proposal
            </label>
            <button type="submit" className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-700">
              New proposal
            </button>
          </form>
        ) : null}
      </div>

      {errorKey && ERRORS[errorKey] ? (
        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900">
          {ERRORS[errorKey]}
          {ref ? ` (reference ${ref})` : ""}
        </p>
      ) : null}

      <div className="rounded-xl border border-zinc-200 bg-white">
        <Filters f={filters} owners={owners} showOwner={owners.length > 1} />
        {problems.length ? (
          <p role="alert" className="border-b border-zinc-100 bg-amber-50 px-5 py-2 text-sm text-amber-900">
            {problems.join(" ")}
          </p>
        ) : null}
        <p className="px-5 pt-3 text-xs text-zinc-500" aria-live="polite">
          {shown.length} of {rows.length} proposal{rows.length === 1 ? "" : "s"}
          {capped ? ` (only the ${REGISTER_LIMIT} most recently updated are searched)` : ""}. Amounts: one-off and monthly are shown separately and never added
          together.
        </p>
        {hasRole(user, "manager") ? <Exports query={exportQuery(sp)} hasFilters={hasActiveFilters(filters)} /> : null}

        {shown.length === 0 ? (
          <p className="px-5 py-6 text-sm text-zinc-500">{rows.length ? "No proposals match these filters." : "No proposals yet."}</p>
        ) : (
          <>
            {/* Wide screens: table */}
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full text-left text-sm">
                <thead className="text-xs uppercase tracking-wide text-zinc-500">
                  <tr className="border-b border-zinc-100">
                    <th scope="col" className="px-5 py-2 font-medium">Proposal</th>
                    <th scope="col" className="px-3 py-2 font-medium">Owner</th>
                    <th scope="col" className="px-3 py-2 font-medium">Status</th>
                    <th scope="col" className="px-3 py-2 font-medium">Version</th>
                    <th scope="col" className="px-3 py-2 font-medium">Amount</th>
                    <th scope="col" className="px-3 py-2 font-medium">Age</th>
                    <th scope="col" className="px-5 py-2 font-medium">Next action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100">
                  {shown.map((r) => {
                    const age = ageInDays(r.createdAt, today);
                    return (
                      <tr key={r.id} className="align-top hover:bg-zinc-50">
                        <td className="px-5 py-3">
                          <Link href={`/proposals/${r.id}`} className="font-medium text-zinc-900 hover:underline">
                            {r.company || "Untitled"}
                          </Link>
                          <div className="font-mono text-xs text-zinc-500">
                            {r.reference}
                            {r.isTest ? <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 font-sans text-[10px] font-semibold text-amber-800">TEST</span> : null}
                          </div>
                        </td>
                        <td className="px-3 py-3 text-zinc-700">{r.ownerName}</td>
                        <td className="px-3 py-3">
                          <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${statusTone(r.status)}`}>{STATUS_LABELS[r.status] ?? r.status}</span>
                          {r.outcome ? <div className={`mt-1 text-xs font-medium ${outcomeTone(r.outcome)}`}>{outcomeText(r.outcome, r.outcomeReason)}</div> : null}
                        </td>
                        <td className="px-3 py-3 text-zinc-700">
                          {r.version ? (
                            <>
                              v{r.version.number}
                              <div className="text-xs text-zinc-500">{VERSION_STATE_LABELS[r.version.state] ?? r.version.state}</div>
                            </>
                          ) : (
                            <span className="text-zinc-400">—</span>
                          )}
                        </td>
                        <td className="px-3 py-3 text-zinc-800">
                          {r.totals.length ? totalsText(r.totals).map((t) => <div key={t}>{t}</div>) : <span className="text-zinc-400">—</span>}
                        </td>
                        <td className="px-3 py-3 text-zinc-700" title={`Created ${fmt(r.createdAt)} · updated ${fmt(r.updatedAt)}`}>
                          {age === 0 ? "today" : `${age} d`}
                        </td>
                        <td className="px-5 py-3 text-zinc-700">
                          {nextAction(r.status, r.outcome).label}
                          {r.followUpOn && nextAction(r.status, r.outcome).key === "follow_up" ? (
                            <div className={`text-xs ${followUpDue(r, today) ? "font-medium text-amber-900" : "text-zinc-500"}`}>
                              {followUpDue(r, today) ? "Due " : "On "}
                              {fmtDay(r.followUpOn)}
                            </div>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Phones: cards */}
            <ul className="divide-y divide-zinc-100 md:hidden">
              {shown.map((r) => {
                const age = ageInDays(r.createdAt, today);
                return (
                  <li key={r.id}>
                    <Link href={`/proposals/${r.id}`} className="block space-y-1 px-5 py-3 hover:bg-zinc-50">
                      <div className="flex items-start justify-between gap-2">
                        <span className="min-w-0 font-medium text-zinc-900">{r.company || "Untitled"}</span>
                        <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${statusTone(r.status)}`}>{STATUS_LABELS[r.status] ?? r.status}</span>
                      </div>
                      <div className="font-mono text-xs text-zinc-500">
                        {r.reference}
                        {r.version ? ` · v${r.version.number}` : ""} · {r.ownerName} · {age === 0 ? "today" : `${age} d`}
                        {r.isTest ? " · TEST" : ""}
                      </div>
                      {r.totals.length ? <div className="text-sm text-zinc-800">{totalsText(r.totals).join(" · ")}</div> : null}
                      {r.outcome ? <div className={`text-xs font-medium ${outcomeTone(r.outcome)}`}>{outcomeText(r.outcome, r.outcomeReason)}</div> : null}
                      <div className="text-xs text-zinc-600">
                        Next: {nextAction(r.status, r.outcome).label}
                        {r.followUpOn && nextAction(r.status, r.outcome).key === "follow_up"
                          ? ` · ${followUpDue(r, today) ? "due" : "on"} ${fmtDay(r.followUpOn)}`
                          : ""}
                      </div>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}

export default function HomePage({ searchParams }: PageProps<"/">) {
  return (
    <Suspense fallback={<div className="h-24" aria-hidden />}>
      <Home searchParams={searchParams} />
    </Suspense>
  );
}
