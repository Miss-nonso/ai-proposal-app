import Link from "next/link";
import { type ReactNode, Suspense } from "react";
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

function FilterGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="space-y-3 rounded-lg border border-zinc-200 bg-zinc-50/60 p-4">
      <legend className="px-1 text-xs font-semibold uppercase tracking-wide text-zinc-500">{title}</legend>
      {children}
    </fieldset>
  );
}

function Filters({ f, owners, showOwner }: { f: RegisterFilters; owners: Array<[string, string]>; showOwner: boolean }) {
  // Filters behind "More filters" that are in use: the panel opens and says how many.
  const more = [
    f.action,
    f.outcome,
    f.version,
    showOwner && f.owner,
    f.minCents !== null || f.maxCents !== null,
    f.from || f.to,
    f.olderThanDays !== null,
  ].filter(Boolean).length;

  return (
    <form method="get" className="border-b border-zinc-100" aria-label="Filter the register">
      <div className="flex flex-wrap items-end gap-3 px-5 pt-4 pb-3">
        <div className="min-w-[14rem] flex-1">
          <label htmlFor="r-q" className={labelCls}>
            Client or reference
          </label>
          <input id="r-q" name="q" defaultValue={f.q} maxLength={100} placeholder="e.g. Harbourline or PRO-2026-0005" className={field} />
        </div>
        <div className="w-full sm:w-48">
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
        <div className="w-full sm:w-56">
          <label htmlFor="r-sort" className={labelCls}>
            Sort
          </label>
          <select id="r-sort" name="sort" defaultValue={f.sort} className={field}>
            <option value="updated">Recently updated</option>
            <option value="oldest">Oldest first</option>
            <option value="amount">Largest amount (chosen billing)</option>
          </select>
        </div>
        <div className="flex items-center gap-3">
          <button type="submit" className="rounded-md bg-zinc-900 px-4 py-1.5 text-sm font-medium text-white hover:bg-zinc-700">
            Apply
          </button>
          {hasActiveFilters(f) ? (
            <Link href="/" className="text-sm text-zinc-600 underline hover:text-zinc-900">
              Clear filters
            </Link>
          ) : null}
        </div>
      </div>
      <div className="flex flex-wrap gap-x-5 gap-y-2 px-5 pb-3">
        <label className="flex items-center gap-1.5 text-sm text-zinc-700">
          <input type="checkbox" name="tests" value="hide" defaultChecked={f.hideTests} className="h-4 w-4 rounded border-zinc-300" />
          Hide test proposals
        </label>
        <label className="flex items-center gap-1.5 text-sm text-zinc-700">
          <input type="checkbox" name="due" value="1" defaultChecked={f.followUpDue} className="h-4 w-4 rounded border-zinc-300" />
          Follow-up due
        </label>
      </div>

      <details open={more > 0} className="border-t border-zinc-100 px-5 py-3">
        <summary className="cursor-pointer text-sm font-medium text-zinc-800 hover:text-zinc-950">
          More filters{more ? ` (${more} in use)` : ""}
        </summary>
        <div className="mt-3 grid gap-4 pb-1 md:grid-cols-2 xl:grid-cols-3">
          <FilterGroup title="Progress">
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
            <div className="grid gap-3 sm:grid-cols-2">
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
            </div>
          </FilterGroup>

          <FilterGroup title={showOwner ? "People and money" : "Money"}>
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
              <label htmlFor="r-billing" className={labelCls}>
                Amount (USD) of
              </label>
              <select id="r-billing" name="billing" defaultValue={f.billing} className={field}>
                <option value="one_off">One-off items</option>
                <option value="monthly">Monthly items</option>
              </select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="r-min" className={labelCls}>
                  Minimum
                </label>
                <input id="r-min" name="min" inputMode="decimal" defaultValue={centsInput(f.minCents)} placeholder="0.00" className={field} />
              </div>
              <div>
                <label htmlFor="r-max" className={labelCls}>
                  Maximum
                </label>
                <input id="r-max" name="max" inputMode="decimal" defaultValue={centsInput(f.maxCents)} placeholder="0.00" className={field} />
              </div>
            </div>
          </FilterGroup>

          <FilterGroup title="Dates">
            <div>
              <label htmlFor="r-datefield" className={labelCls}>
                Date to filter on
              </label>
              <select id="r-datefield" name="datefield" defaultValue={f.dateField} className={field}>
                <option value="created">Created</option>
                <option value="sent">First sent</option>
              </select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="r-from" className={labelCls}>
                  From
                </label>
                <input id="r-from" type="date" name="from" defaultValue={f.from ?? ""} className={field} />
              </div>
              <div>
                <label htmlFor="r-to" className={labelCls}>
                  To
                </label>
                <input id="r-to" type="date" name="to" defaultValue={f.to ?? ""} className={field} />
              </div>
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
          </FilterGroup>
        </div>
      </details>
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
    <section aria-labelledby="exports-h" className="border-b border-zinc-200 bg-zinc-50 px-5 py-4 text-sm">
      <h2 id="exports-h" className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
        Downloads (CSV)
      </h2>
      <div className="mt-2 flex flex-wrap items-end gap-x-6 gap-y-3">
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
      </div>
      <p className="mt-2 text-xs text-zinc-500">Exports are recorded in the event log. Spreadsheet formulas in the data are shown as text.</p>
    </section>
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
        {hasRole(user, "manager") ? <Exports query={exportQuery(sp)} hasFilters={hasActiveFilters(filters)} /> : null}
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-5 pt-5" aria-live="polite">
          <h2 className="text-base font-semibold text-zinc-900">
            {shown.length} of {rows.length} proposal{rows.length === 1 ? "" : "s"}
          </h2>
          <p className="text-xs text-zinc-500">
            {capped ? `Only the ${REGISTER_LIMIT} most recently updated are searched. ` : ""}One-off and monthly amounts are shown separately and never added
            together.
          </p>
        </div>

        {shown.length === 0 ? (
          <p className="px-5 py-6 text-sm text-zinc-500">{rows.length ? "No proposals match these filters." : "No proposals yet."}</p>
        ) : (
          <>
            {/* Wide screens: a bordered table, one row per proposal */}
            <div className="hidden px-5 pb-5 pt-3 lg:block">
              <div className="overflow-x-auto rounded-lg border border-zinc-300">
                <table className="w-full border-collapse text-left text-sm">
                  <caption className="sr-only">Proposals</caption>
                  <thead className="bg-zinc-100 text-xs font-semibold uppercase tracking-wide text-zinc-600">
                    <tr className="border-b border-zinc-300">
                      <th scope="col" className="w-36 px-4 py-2.5">Reference</th>
                      <th scope="col" className="px-4 py-2.5">Client</th>
                      <th scope="col" className="px-4 py-2.5">Owner</th>
                      <th scope="col" className="px-4 py-2.5">Status</th>
                      <th scope="col" className="px-4 py-2.5">Version</th>
                      <th scope="col" className="px-4 py-2.5 text-right">Amount</th>
                      <th scope="col" className="px-4 py-2.5">Created</th>
                      <th scope="col" className="px-4 py-2.5">Next action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((r) => {
                      const age = ageInDays(r.createdAt, today);
                      const next = nextAction(r.status, r.outcome);
                      return (
                        // The reference is the row's one link; it stretches over the whole row, so a click anywhere opens the proposal.
                        <tr key={r.id} className="relative cursor-pointer border-b border-zinc-200 align-top last:border-b-0 even:bg-zinc-50/70 hover:bg-sky-50/60">
                          <td className="whitespace-nowrap px-4 py-3">
                            <Link
                              href={`/proposals/${r.id}`}
                              aria-label={`${r.reference}${r.company ? `, ${r.company}` : ""}`}
                              className="font-mono text-sm font-semibold text-zinc-900 underline-offset-2 after:absolute after:inset-0 after:content-[''] hover:underline focus-visible:outline-none focus-visible:after:rounded-sm focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-sky-600"
                            >
                              {r.reference}
                            </Link>
                            {r.isTest ? (
                              <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">TEST</span>
                            ) : null}
                          </td>
                          <td className="max-w-[16rem] px-4 py-3">
                            <span className="font-medium text-zinc-900">
                              {r.company || <span className="italic text-zinc-500">No client name yet</span>}
                            </span>
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 text-zinc-700">{r.ownerName}</td>
                          <td className="px-4 py-3">
                            <span className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${statusTone(r.status)}`}>
                              {STATUS_LABELS[r.status] ?? r.status}
                            </span>
                            {r.outcome ? <div className={`mt-1 text-xs font-medium ${outcomeTone(r.outcome)}`}>{outcomeText(r.outcome, r.outcomeReason)}</div> : null}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 text-zinc-700">
                            {r.version ? (
                              <>
                                v{r.version.number}
                                <div className="text-xs text-zinc-500">{VERSION_STATE_LABELS[r.version.state] ?? r.version.state}</div>
                              </>
                            ) : (
                              <span className="text-zinc-400">—</span>
                            )}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 text-right tabular-nums text-zinc-900">
                            {r.totals.length ? totalsText(r.totals).map((t) => <div key={t}>{t}</div>) : <span className="text-zinc-400">—</span>}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 text-zinc-700" title={`Updated ${fmt(r.updatedAt)}`}>
                            {fmt(r.createdAt)}
                            <div className="text-xs text-zinc-500">{age === 0 ? "today" : `${age} day${age === 1 ? "" : "s"} ago`}</div>
                          </td>
                          <td className="px-4 py-3 text-zinc-800">
                            {next.label}
                            {r.followUpOn && next.key === "follow_up" ? (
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
            </div>

            {/* Narrow screens: one bordered card per proposal */}
            <ul className="space-y-3 px-4 pb-4 pt-3 lg:hidden" aria-label="Proposals">
              {shown.map((r) => {
                const age = ageInDays(r.createdAt, today);
                const next = nextAction(r.status, r.outcome);
                return (
                  <li key={r.id}>
                    <Link
                      href={`/proposals/${r.id}`}
                      className="block overflow-hidden rounded-lg border border-zinc-300 bg-white shadow-sm hover:border-zinc-400 hover:shadow"
                    >
                      <div className="flex items-start justify-between gap-3 border-b border-zinc-200 bg-zinc-50 px-4 py-2.5">
                        <div className="min-w-0">
                          <p className="font-mono text-sm font-semibold text-zinc-900">
                            {r.reference}
                            {r.isTest ? (
                              <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 font-sans text-[10px] font-semibold text-amber-800">TEST</span>
                            ) : null}
                          </p>
                          <p className="truncate font-medium text-zinc-900">{r.company || <span className="italic text-zinc-500">No client name yet</span>}</p>
                        </div>
                        <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${statusTone(r.status)}`}>{STATUS_LABELS[r.status] ?? r.status}</span>
                      </div>
                      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 px-4 py-3 text-sm">
                        <div>
                          <dt className="text-xs text-zinc-500">Owner</dt>
                          <dd className="truncate text-zinc-800">{r.ownerName}</dd>
                        </div>
                        <div>
                          <dt className="text-xs text-zinc-500">Version</dt>
                          <dd className="text-zinc-800">
                            {r.version ? `v${r.version.number} · ${VERSION_STATE_LABELS[r.version.state] ?? r.version.state}` : "Not submitted"}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-xs text-zinc-500">Amount</dt>
                          <dd className="tabular-nums text-zinc-900">
                            {r.totals.length ? totalsText(r.totals).map((t) => <div key={t}>{t}</div>) : <span className="text-zinc-400">—</span>}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-xs text-zinc-500">Created</dt>
                          <dd className="text-zinc-800">
                            {fmt(r.createdAt)} <span className="text-xs text-zinc-500">({age === 0 ? "today" : `${age} d`})</span>
                          </dd>
                        </div>
                        {r.outcome ? (
                          <div className="col-span-2">
                            <dt className="text-xs text-zinc-500">Outcome</dt>
                            <dd className={`font-medium ${outcomeTone(r.outcome)}`}>{outcomeText(r.outcome, r.outcomeReason)}</dd>
                          </div>
                        ) : null}
                      </dl>
                      <p className="border-t border-zinc-200 px-4 py-2 text-sm text-zinc-700">
                        <span className="font-medium text-zinc-900">Next:</span> {next.label}
                        {r.followUpOn && next.key === "follow_up" ? ` · ${followUpDue(r, today) ? "due" : "on"} ${fmtDay(r.followUpOn)}` : ""}
                      </p>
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
