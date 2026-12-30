import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { requireUserWithClient } from "@/lib/auth";
import { snapshotFromRows } from "@/lib/settings/schema";
import { MarkReadButton } from "./mark-read-button";

const EMAIL_LABELS: Record<string, string> = {
  pending: "Email: waiting to be sent",
  sending: "Email: being sent",
  sent: "Email: sent",
  failed: "Email: not sent",
  skipped: "Email: not sent",
};

export const metadata: Metadata = { title: "Alerts · Proposals" };

async function AlertList() {
  const { supabase } = await requireUserWithClient();
  const [alertsRes, settingsRes] = await Promise.all([
    supabase.from("alerts").select("id, kind, proposal_id, title, body, created_at, read_at, email_state, email_error").order("created_at", { ascending: false }).limit(100),
    supabase.from("app_settings").select("key, value"),
  ]);
  if (alertsRes.error) throw alertsRes.error;
  if (settingsRes.error) throw settingsRes.error;
  const tz = snapshotFromRows(settingsRes.data ?? []).timeZone;
  const fmt = (iso: string) => new Date(iso).toLocaleString("en-GB", { timeZone: tz, dateStyle: "medium", timeStyle: "short" });
  const alerts = alertsRes.data ?? [];
  const unread = alerts.filter((a) => !a.read_at).map((a) => a.id as string);

  if (!alerts.length) {
    return <p className="rounded-xl border border-zinc-200 bg-white p-6 text-sm text-zinc-600">No alerts.</p>;
  }
  return (
    <div className="space-y-3">
      {unread.length ? <MarkReadButton ids={null} label={`Mark all ${unread.length} as read`} /> : null}
      <ul className="space-y-3">
        {alerts.map((a) => (
          <li
            key={a.id}
            className={`rounded-xl border p-4 text-sm ${a.read_at ? "border-zinc-200 bg-white" : "border-amber-300 bg-amber-50"}`}
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <p className="font-medium text-zinc-900">
                {a.read_at ? null : <span className="mr-2 rounded-full bg-amber-200 px-2 py-0.5 text-xs text-amber-900">New</span>}
                {a.title}
              </p>
              <span className="text-xs text-zinc-500">{fmt(a.created_at)}</span>
            </div>
            {a.body ? <p className="mt-1 whitespace-pre-wrap text-zinc-700">{a.body}</p> : null}
            <p className={`mt-1 text-xs ${a.email_state === "failed" ? "text-red-700" : "text-zinc-500"}`}>
              {EMAIL_LABELS[a.email_state as string] ?? a.email_state}
              {a.email_state !== "sent" && a.email_error ? ` — ${a.email_error}` : ""}
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              {a.proposal_id ? (
                <Link href={`/proposals/${a.proposal_id}`} className="rounded-md border border-zinc-300 px-2.5 py-1 text-xs hover:bg-zinc-50">
                  Open proposal
                </Link>
              ) : null}
              {a.read_at ? null : <MarkReadButton ids={[a.id as string]} label="Mark as read" />}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function AlertsPage() {
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">Alerts</h1>
        <p className="mt-1 text-sm text-zinc-600">Sends that bounced, failed or could not be confirmed, proposals that expired, and approvals waiting for you. Each alert is also emailed.</p>
      </div>
      <Suspense fallback={<div className="h-32 animate-pulse rounded-xl bg-zinc-100" aria-label="Loading alerts" />}>
        <AlertList />
      </Suspense>
    </div>
  );
}
