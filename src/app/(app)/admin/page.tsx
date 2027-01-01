import type { Metadata } from "next";
import { Suspense } from "react";
import { requireRole } from "@/lib/auth";
import { createUserClient } from "@/lib/supabase/server";
import { failureSwitchState } from "@/lib/failure-switch";
import { summariseAiCost, dayInTimeZone, type AiRunRow } from "@/lib/admin/ai-cost";
import { FailureSwitchForm } from "./failure-switch-form";
import { ResolveErrorButton, RetryAlertEmailButton } from "./row-actions";
import { UserAccessForm } from "./user-access-form";
import { AccountButtons, InviteForm } from "./account-forms";

export const metadata: Metadata = { title: "Admin · Proposals" };

// The testing-only failure switch is hidden for now (owner, 2027-01-01). It was off when hidden.
const SHOW_FAILURE_SWITCH = false;

function formatWhen(iso: string, timeZone: string) {
  return new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone,
  }).format(new Date(iso));
}

const usd = (micro: number) => `$${(micro / 1_000_000).toFixed(4)}`;
const DELIVERY_LABEL: Record<string, string> = { sending: "Sending (no outcome yet)", delivery_not_confirmed: "Not confirmed" };
const COST_DAYS = 14;

/** Read once per request, outside render (keeps the component pure). */
function clock(timeZone: string) {
  const now = new Date();
  return { since: new Date(now.getTime() - (COST_DAYS + 1) * 86_400_000).toISOString(), today: dayInTimeZone(now.toISOString(), timeZone) };
}

function str(v: unknown): string | null {
  return typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v) ? v : null;
}

async function AdminContent() {
  const admin = await requireRole("admin");
  const supabase = await createUserClient();

  const { since } = clock("UTC");
  const [usersRes, errorsRes, eventsRes, tzRes, switchRes, runsRes, aiSettingsRes, deliveriesRes, alertsRes] = await Promise.all([
    supabase
      .from("profiles")
      .select("id, email, full_name, roles, is_active, created_at, must_change_password, temp_password_expires_at, invited_at")
      .order("created_at", { ascending: true }),
    supabase
      .from("errors")
      .select("reference, occurred_at, area, message, request_path, details, resolved_at, resolved_by")
      .order("resolved_at", { ascending: false, nullsFirst: true })
      .order("occurred_at", { ascending: false })
      .limit(40),
    supabase
      .from("events")
      .select("id, occurred_at, event_type, summary, actor_id")
      .order("occurred_at", { ascending: false })
      .limit(20),
    supabase.from("app_settings").select("value").eq("key", "business_timezone").maybeSingle(),
    supabase.from("app_settings").select("value").eq("key", "failure_switch").maybeSingle(),
    supabase
      .from("ai_runs")
      .select("proposal_id, actor_id, status, reserved_micro_usd, cost_micro_usd, created_at")
      .gte("created_at", since)
      .order("created_at", { ascending: false })
      .limit(5000),
    supabase.from("app_settings").select("value").eq("key", "ai_settings").maybeSingle(),
    supabase
      .from("deliveries")
      .select("id, proposal_id, version_id, state, attempt, is_test, subject, recipient_email, updated_at, proposals (reference)")
      .in("state", ["sending", "delivery_not_confirmed"])
      .order("updated_at", { ascending: true })
      .limit(50),
    supabase.rpc("admin_failed_alert_emails", { p_limit: 50 }),
  ]);

  const loadError =
    usersRes.error ?? errorsRes.error ?? eventsRes.error ?? tzRes.error ?? switchRes.error ?? runsRes.error ?? aiSettingsRes.error ?? deliveriesRes.error ?? alertsRes.error;
  if (loadError) throw loadError;

  const timeZone = typeof tzRes.data?.value === "string" ? tzRes.data.value : "Africa/Lagos";
  const users = usersRes.data ?? [];
  const nameById = new Map(users.map((u) => [u.id, u.full_name]));
  const failureSwitch = failureSwitchState(switchRes.data?.value);

  // AI cost against the daily ceiling (counted like the database does).
  const cost = summariseAiCost((runsRes.data ?? []) as AiRunRow[], timeZone);
  const capMicro = Number((aiSettingsRes.data?.value as { daily_spend_cap_micro_usd?: number } | null)?.daily_spend_cap_micro_usd ?? 3_000_000);
  const { today } = clock(timeZone);
  const nowMs = Date.parse(new Date().toISOString());
  const todayMicro = cost.byDay.find((d) => d.key === today)?.micro ?? 0;

  // Proposal links for errors (from the ids the error details carry).
  const errors = errorsRes.data ?? [];
  const ids = { versions: new Set<string>(), deliveries: new Set<string>(), runs: new Set<string>() };
  for (const e of errors) {
    const d = (e.details ?? {}) as Record<string, unknown>;
    const v = str(d.versionId), dl = str(d.deliveryId), r = str(d.runId);
    if (v) ids.versions.add(v);
    if (dl) ids.deliveries.add(dl);
    if (r) ids.runs.add(r);
  }
  const [verRes, delRes, runRes] = await Promise.all([
    ids.versions.size ? supabase.from("proposal_versions").select("id, proposal_id").in("id", [...ids.versions]) : null,
    ids.deliveries.size ? supabase.from("deliveries").select("id, proposal_id").in("id", [...ids.deliveries]) : null,
    ids.runs.size ? supabase.from("ai_runs").select("id, proposal_id").in("id", [...ids.runs]) : null,
  ]);
  const proposalOf = new Map<string, string>();
  for (const res of [verRes, delRes, runRes]) for (const row of res?.data ?? []) proposalOf.set(row.id, row.proposal_id);
  const errorProposal = (details: unknown) => {
    const d = (details ?? {}) as Record<string, unknown>;
    return str(d.proposalId) ?? [str(d.versionId), str(d.deliveryId), str(d.runId)].map((x) => (x ? proposalOf.get(x) : undefined)).find(Boolean) ?? null;
  };

  const proposalIds = new Set<string>([...cost.byProposal.map((p) => p.key), ...errors.map((e) => errorProposal(e.details)).filter((x): x is string => !!x)]);
  const { data: proposalRows, error: pErr } = proposalIds.size
    ? await supabase.from("proposals").select("id, reference").in("id", [...proposalIds])
    : { data: [], error: null };
  if (pErr) throw pErr;
  const refOf = new Map((proposalRows ?? []).map((p) => [p.id, p.reference as string]));
  const deliveries = deliveriesRes.data ?? [];
  const failedAlerts = (alertsRes.data ?? []) as { id: string; created_at: string; kind: string; title: string; recipient: string; email_error: string; proposal_id: string | null }[];

  return (
    <div className="space-y-10">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">Admin</h1>
        <p className="mt-1 text-sm text-zinc-600">
          Times shown in {timeZone}. Invite people under “Users and roles”; there is no public sign-up.
        </p>
        <p className="mt-2 text-sm">
          <a href="/admin/content" className="font-medium text-zinc-900 underline">
            Content library
          </a>{" "}
          — company details, logo, standard terms, payment wording, rate card and case studies, with their change history.
        </p>
        <p className="mt-1 text-sm">
          <a href="/admin/settings" className="font-medium text-zinc-900 underline">
            Settings
          </a>{" "}
          — approval rule, reminders, time zone, test mode and AI limits.
        </p>
        <p className="mt-1 text-sm">
          <a href="/admin/removals" className="font-medium text-zinc-900 underline">
            Removals
          </a>{" "}
          — removal requests waiting for a decision, and removed proposals (restorable for 30 days).
        </p>
      </div>

      <section>
        <h2 className="text-lg font-semibold text-zinc-900">Users and roles</h2>
        <div className="mt-3">
          <InviteForm />
        </div>
        <div className="mt-3 divide-y divide-zinc-200 rounded-xl border border-zinc-200 bg-white">
          {users.map((u) => (
            <div key={u.id} className="flex flex-col gap-2 p-4 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <p className="font-medium text-zinc-900">
                  {u.full_name}
                  {!u.is_active ? (
                    <span className="ml-2 rounded bg-zinc-200 px-1.5 py-0.5 text-xs text-zinc-700">disabled</span>
                  ) : u.must_change_password ? (
                    <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-xs text-amber-900">
                      {u.temp_password_expires_at && Date.parse(u.temp_password_expires_at) < nowMs
                        ? "invite expired"
                        : `invited, temporary password works until ${u.temp_password_expires_at ? formatWhen(u.temp_password_expires_at, timeZone) : "—"}`}
                    </span>
                  ) : null}
                </p>
                <p className="text-sm text-zinc-600">{u.email}</p>
                <div className="mt-2">
                  <AccountButtons userId={u.id} email={u.email} pending={u.must_change_password} active={u.is_active} />
                </div>
              </div>
              <UserAccessForm
                userId={u.id}
                roles={u.roles as string[]}
                isActive={u.is_active}
                isSelf={u.id === admin.id}
              />
            </div>
          ))}
        </div>
      </section>

      {/* Failure switch: hidden for now (owner, 2027-01-01). Set SHOW_FAILURE_SWITCH to true to bring it back. */}
      {SHOW_FAILURE_SWITCH ? (
      <section id="failure-switch">
        <h2 className="text-lg font-semibold text-zinc-900">Failure switch</h2>
        <p className="mt-1 text-sm text-zinc-600">
          For testing only. Makes the chosen steps fail on purpose so the error messages, reference IDs and retries can be checked. It switches itself off
          after at most 15 minutes, every user sees a red banner while it is on, and each change is logged.
        </p>
        <div className="mt-3 rounded-xl border border-zinc-200 bg-white p-4">
          <FailureSwitchForm
            key={`${failureSwitch.targets.join(",")}:${failureSwitch.expiresAt ?? "off"}`}
            active={failureSwitch.active}
            targets={failureSwitch.targets}
            until={failureSwitch.expiresAt ? formatWhen(failureSwitch.expiresAt, timeZone) : null}
          />
        </div>
      </section>
      ) : null}

      <section id="ai-cost">
        <h2 className="text-lg font-semibold text-zinc-900">AI cost</h2>
        <p className="mt-1 text-sm text-zinc-600">
          Today: <span className="font-medium text-zinc-900">{usd(todayMicro)}</span> of the {usd(capMicro)} daily limit (
          {capMicro > 0 ? Math.round((todayMicro / capMicro) * 100) : 0}%). Last {COST_DAYS} days: {usd(cost.total)} over {cost.runs} runs. Unfinished runs
          count at their reservation, as the limit does.
        </p>
        <div className="mt-3 grid gap-4 lg:grid-cols-3">
          <CostTable title="By day" head="Day" rows={cost.byDay.map((d) => ({ key: d.key, label: d.key === today ? `${d.key} (today)` : d.key, micro: d.micro, runs: d.runs, over: d.micro > capMicro }))} />
          <CostTable
            title="By proposal"
            head="Proposal"
            rows={cost.byProposal.slice(0, 15).map((p) => ({ key: p.key, label: refOf.get(p.key) ?? "Unknown", href: `/proposals/${p.key}`, micro: p.micro, runs: p.runs }))}
          />
          <CostTable title="By user" head="User" rows={cost.byUser.map((u) => ({ key: u.key, label: nameById.get(u.key) ?? "Unknown user", micro: u.micro, runs: u.runs }))} />
        </div>
      </section>

      <section id="deliveries">
        <h2 className="text-lg font-semibold text-zinc-900">Sends needing a person</h2>
        <p className="mt-1 text-sm text-zinc-600">
          Emails still “sending” (stuck sends become “not confirmed” after 10 minutes) or not confirmed. A manager checks the sending mailbox’s Sent folder and
          records the result on the version page. These are never sent again automatically.
        </p>
        {deliveries.length > 0 ? (
          <ul className="mt-3 divide-y divide-zinc-200 rounded-xl border border-zinc-200 bg-white text-sm">
            {deliveries.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2">
                <a className="font-medium text-zinc-900 underline" href={`/proposals/${d.proposal_id}/versions/${d.version_id}`}>
                  {(d.proposals as unknown as { reference: string } | null)?.reference ?? "Proposal"}
                </a>
                <span className={d.state === "delivery_not_confirmed" ? "text-amber-800" : "text-zinc-700"}>{DELIVERY_LABEL[d.state] ?? d.state}</span>
                <span className="text-zinc-600">to {d.recipient_email}{d.is_test ? " (test)" : ""}, attempt {d.attempt}</span>
                <span className="text-zinc-500">since {formatWhen(d.updated_at, timeZone)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-3 text-sm text-zinc-600">None. Every send has a recorded outcome.</p>
        )}
      </section>

      <section id="alert-emails">
        <h2 className="text-lg font-semibold text-zinc-900">Alert emails that failed</h2>
        <p className="mt-1 text-sm text-zinc-600">Internal alert emails to staff that the mail server refused or that never finished. The alert itself is still in the person’s Alerts page.</p>
        {failedAlerts.length > 0 ? (
          <ul className="mt-3 divide-y divide-zinc-200 rounded-xl border border-zinc-200 bg-white text-sm">
            {failedAlerts.map((a) => (
              <li key={a.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-start sm:justify-between">
                <div>
                  <p className="text-zinc-900">{a.title}</p>
                  <p className="text-xs text-zinc-600">
                    To {a.recipient} · {formatWhen(a.created_at, timeZone)}
                    {a.email_error ? ` · ${a.email_error}` : ""}
                  </p>
                </div>
                <RetryAlertEmailButton alertId={a.id} unclear={a.email_error.startsWith("No outcome")} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-3 text-sm text-zinc-600">None.</p>
        )}
      </section>

      <section id="errors">
        <h2 className="text-lg font-semibold text-zinc-900">Errors</h2>
        <p className="mt-1 text-sm text-zinc-600">Open errors first. The reference is what users see in the app; search for it here.</p>
        {errors.length > 0 ? (
          <div className="mt-3 overflow-x-auto rounded-xl border border-zinc-200 bg-white">
            <table className="w-full text-left text-sm">
              <thead className="bg-zinc-50 text-zinc-600">
                <tr>
                  <th className="px-4 py-2 font-medium">Reference</th>
                  <th className="px-4 py-2 font-medium">When</th>
                  <th className="px-4 py-2 font-medium">Area</th>
                  <th className="px-4 py-2 font-medium">Message</th>
                  <th className="px-4 py-2 font-medium">Proposal</th>
                  <th className="px-4 py-2 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200">
                {errors.map((e) => {
                  const pid = errorProposal(e.details);
                  return (
                    <tr key={e.reference} className={e.resolved_at ? "text-zinc-500" : undefined}>
                      <td className="whitespace-nowrap px-4 py-2 font-mono text-xs">{e.reference}</td>
                      <td className="whitespace-nowrap px-4 py-2">{formatWhen(e.occurred_at, timeZone)}</td>
                      <td className="px-4 py-2">{e.area}</td>
                      <td className="px-4 py-2">{e.message}</td>
                      <td className="whitespace-nowrap px-4 py-2">
                        {pid ? (
                          <a className="underline" href={`/proposals/${pid}`}>
                            {refOf.get(pid) ?? "Open"}
                          </a>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="px-4 py-2">
                        {e.resolved_at ? (
                          <span className="text-xs">
                            Resolved {formatWhen(e.resolved_at, timeZone)}
                            {e.resolved_by ? ` by ${nameById.get(e.resolved_by) ?? "unknown"}` : ""}
                          </span>
                        ) : (
                          <ResolveErrorButton reference={e.reference} />
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="mt-3 text-sm text-zinc-600">No errors recorded.</p>
        )}
      </section>

      <section>
        <h2 className="text-lg font-semibold text-zinc-900">Recent activity</h2>
        <ul className="mt-3 divide-y divide-zinc-200 rounded-xl border border-zinc-200 bg-white text-sm">
          {(eventsRes.data ?? []).map((ev) => (
            <li key={ev.id} className="flex flex-wrap gap-x-4 gap-y-1 px-4 py-2">
              <span className="whitespace-nowrap text-zinc-500">{formatWhen(ev.occurred_at, timeZone)}</span>
              <span className="text-zinc-900">{ev.summary}</span>
              <span className="text-zinc-500">{ev.actor_id ? nameById.get(ev.actor_id) ?? "Unknown user" : "System"}</span>
            </li>
          ))}
          {(eventsRes.data ?? []).length === 0 ? (
            <li className="px-4 py-2 text-zinc-600">No activity yet.</li>
          ) : null}
        </ul>
      </section>

      <section>
        <h2 className="text-lg font-semibold text-zinc-900">Checks</h2>
        <p className="mt-2 text-sm text-zinc-600">
          <a className="underline" href="/api/admin/pdf-check">
            Download the PDF font check
          </a>{" "}
          — confirms dollar amounts, accented names and long text render correctly on this deployment.
        </p>
      </section>
    </div>
  );
}

type CostRow = { key: string; label: string; href?: string; micro: number; runs: number; over?: boolean };

function CostTable({ title, head, rows }: { title: string; head: string; rows: CostRow[] }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-zinc-200 bg-white">
      <p className="border-b border-zinc-200 px-4 py-2 text-sm font-medium text-zinc-800">{title}</p>
      {rows.length === 0 ? (
        <p className="px-4 py-3 text-sm text-zinc-600">No AI runs.</p>
      ) : (
        <table className="w-full text-left text-sm">
          <thead className="text-xs text-zinc-500">
            <tr>
              <th className="px-4 py-1.5 font-medium">{head}</th>
              <th className="px-4 py-1.5 text-right font-medium">Cost</th>
              <th className="px-4 py-1.5 text-right font-medium">Runs</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-100">
            {rows.map((r) => (
              <tr key={r.key}>
                <td className="px-4 py-1.5">
                  {r.href ? (
                    <a className="underline" href={r.href}>
                      {r.label}
                    </a>
                  ) : (
                    r.label
                  )}
                </td>
                <td className={`px-4 py-1.5 text-right tabular-nums ${r.over ? "text-red-700" : ""}`}>{usd(r.micro)}</td>
                <td className="px-4 py-1.5 text-right tabular-nums">{r.runs}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

export default function AdminPage() {
  return (
    <Suspense fallback={<div className="h-40" aria-hidden />}>
      <AdminContent />
    </Suspense>
  );
}
