import type { Metadata } from "next";
import { io } from "next/cache";
import Link from "next/link";
import { Suspense } from "react";
import { requireRole } from "@/lib/auth";
import { STATUS_LABELS } from "@/lib/proposals/status";
import { purgeEnabled, REMOVAL_DAYS } from "@/lib/proposals/removal";
import { createServiceClient } from "@/lib/supabase/admin";
import { createUserClient } from "@/lib/supabase/server";
import { RestoreButton } from "./restore-button";

export const metadata: Metadata = { title: "Removals · Proposals" };

type Removed = {
  id: string;
  reference: string;
  company_name: string;
  is_test: boolean;
  owner_name: string;
  removed_at: string;
  removed_by_name: string | null;
  removal_reason: string;
  requested_by_name: string | null;
  restores_to: string;
  purge_after: string;
  purged_at: string | null;
};

/** IDs still inside their restore period (read at request time, after io()). */
function restorableIds(rows: Removed[]): Set<string> {
  const now = Date.now();
  return new Set(rows.filter((r) => !r.purged_at && new Date(r.purge_after).getTime() > now).map((r) => r.id));
}

function fmt(iso: string, timeZone: string) {
  return new Date(iso).toLocaleString("en-GB", { timeZone, dateStyle: "medium", timeStyle: "short" });
}

async function Removals({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireRole("admin");
  // Request-time only: restore deadlines are compared with the clock.
  await io();
  const sp = await searchParams;
  const supabase = await createUserClient();
  const [tzRes, requestsRes, removedRes] = await Promise.all([
    supabase.from("app_settings").select("value").eq("key", "business_timezone").maybeSingle(),
    supabase
      .from("proposals")
      .select("id, reference, company_name, status, is_test, removal_requested_at, removal_requested_by, removal_request_reason")
      .not("removal_requested_at", "is", null)
      .order("removal_requested_at", { ascending: true }),
    supabase.rpc("admin_removed_proposals"),
  ]);
  const err = tzRes.error ?? requestsRes.error ?? removedRes.error;
  if (err) throw err;
  const timeZone = typeof tzRes.data?.value === "string" ? tzRes.data.value : "Africa/Lagos";
  const requests = requestsRes.data ?? [];
  const removed = (removedRes.data ?? []) as Removed[];
  const requesterIds = [...new Set(requests.map((r) => r.removal_requested_by as string))];
  const { data: people } = requesterIds.length
    ? await createServiceClient().from("profiles").select("id, full_name").in("id", requesterIds)
    : { data: [] as { id: string; full_name: string }[] };
  const nameOf = new Map((people ?? []).map((p) => [p.id, p.full_name]));
  const restorable = restorableIds(removed);
  const justRemoved = typeof sp.removed === "string" ? sp.removed : null;
  const deletionOn = purgeEnabled();

  return (
    <div className="space-y-10">
      <div>
        <p className="text-sm text-zinc-500">
          <Link href="/admin" className="hover:underline">
            Admin
          </Link>{" "}
          / Removals
        </p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight text-zinc-900">Removals</h1>
        <p className="mt-1 text-sm text-zinc-600">
          Anyone who can see a proposal can ask for its removal; an admin approves or refuses it on the proposal’s Activity tab. A removed
          proposal is hidden everywhere and can be restored here for {REMOVAL_DAYS} days, then it is deleted permanently. The activity log keeps
          its entries. Times in {timeZone}.
        </p>
        {!deletionOn ? (
          <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            Permanent deletion is switched off until the restore drill has passed (docs/RUNBOOK.md). Until then, removed proposals stay hidden
            here after {REMOVAL_DAYS} days instead of being deleted.
          </p>
        ) : null}
        {justRemoved ? (
          <p role="status" className="mt-2 text-sm text-emerald-800">
            {justRemoved} removed. It is listed below and can be restored for {REMOVAL_DAYS} days.
          </p>
        ) : null}
      </div>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-zinc-900">Waiting for a decision ({requests.length})</h2>
        {requests.length === 0 ? (
          <p className="text-sm text-zinc-500">No removal requests.</p>
        ) : (
          <ul className="divide-y divide-zinc-200 rounded-xl border border-zinc-200 bg-white">
            {requests.map((r) => (
              <li key={r.id} className="flex flex-col gap-1 p-4 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0 text-sm">
                  <p className="font-medium text-zinc-900">
                    {r.reference} · {r.company_name || "No company yet"} {r.is_test ? <span className="text-xs text-amber-800">(test)</span> : null}
                  </p>
                  <p className="text-zinc-600">
                    {nameOf.get(r.removal_requested_by as string) ?? "Someone"} on {fmt(r.removal_requested_at as string, timeZone)}: “
                    {r.removal_request_reason}” · {STATUS_LABELS[r.status] ?? r.status}
                  </p>
                </div>
                <Link href={`/proposals/${r.id}?step=activity`} className="shrink-0 text-sm font-medium text-zinc-900 underline">
                  Decide
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-zinc-900">Removed ({removed.filter((r) => !r.purged_at).length})</h2>
        {removed.length === 0 ? (
          <p className="text-sm text-zinc-500">Nothing removed.</p>
        ) : (
          <ul className="divide-y divide-zinc-200 rounded-xl border border-zinc-200 bg-white">
            {removed.map((r) => {
              const canRestore = restorable.has(r.id);
              return (
                <li key={r.id} className="flex flex-col gap-2 p-4 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 text-sm">
                    <p className="font-medium text-zinc-900">
                      {r.reference} · {r.purged_at ? "Deleted permanently" : r.company_name || "No company"}{" "}
                      {r.is_test ? <span className="text-xs text-amber-800">(test)</span> : null}
                    </p>
                    <p className="text-zinc-600">
                      Removed {fmt(r.removed_at, timeZone)} by {r.removed_by_name ?? "unknown"}
                      {r.requested_by_name ? ` (asked by ${r.requested_by_name})` : ""}: “{r.removal_reason}” · owner {r.owner_name}
                    </p>
                    <p className="text-zinc-500">
                      {r.purged_at
                        ? `Deleted ${fmt(r.purged_at, timeZone)}.`
                        : canRestore
                          ? `Restorable until ${fmt(r.purge_after, timeZone)} (back as ${STATUS_LABELS[r.restores_to] ?? r.restores_to}).`
                          : deletionOn
                            ? "Due for deletion at the next daily run."
                            : "Past the restore period; kept hidden while permanent deletion is off."}
                    </p>
                  </div>
                  {canRestore ? <RestoreButton proposalId={r.id} reference={r.reference} /> : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

export default function RemovalsPage({ searchParams }: PageProps<"/admin/removals">) {
  return (
    <Suspense fallback={<div className="h-48 animate-pulse rounded-xl bg-zinc-100" aria-label="Loading removals" />}>
      <Removals searchParams={searchParams} />
    </Suspense>
  );
}
