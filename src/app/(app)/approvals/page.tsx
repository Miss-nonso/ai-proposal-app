import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { requireRole } from "@/lib/auth";
import { todayInTimeZone } from "@/lib/intake/dates";
import { snapshotFromRows } from "@/lib/settings/schema";
import { createUserClient } from "@/lib/supabase/server";
import { totalsText } from "@/lib/versions/content";
import { loadApprovalQueue } from "@/lib/versions/load";

export const metadata: Metadata = { title: "Approvals · Proposals" };

function waiting(fromIso: string, today: string): string {
  const days = Math.floor((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${fromIso.slice(0, 10)}T00:00:00Z`)) / 86_400_000);
  return days <= 0 ? "today" : `${days} day${days === 1 ? "" : "s"}`;
}

async function Queue() {
  const user = await requireRole("manager");
  const supabase = await createUserClient();
  const [items, settingsRes] = await Promise.all([loadApprovalQueue(supabase), supabase.from("app_settings").select("key, value")]);
  if (settingsRes.error) throw settingsRes.error;
  const tz = snapshotFromRows(settingsRes.data ?? []).timeZone;
  const today = todayInTimeZone(tz);

  if (!items.length) {
    return <p className="rounded-xl border border-zinc-200 bg-white p-6 text-sm text-zinc-600">Nothing is waiting for approval.</p>;
  }
  return (
    <ul className="space-y-3">
      {items.map((q) => {
        const mine = q.ownerId === user.id || q.createdBy === user.id;
        return (
          <li key={q.versionId}>
            <Link
              href={`/proposals/${q.proposalId}/versions/${q.versionId}`}
              className="block rounded-xl border border-zinc-200 bg-white p-4 hover:border-zinc-300 hover:bg-zinc-50"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate font-medium text-zinc-900">{q.clientCompany || "Untitled"}</p>
                  <p className="text-sm text-zinc-600">
                    {q.reference} · version {q.number} · {q.ownerName}
                  </p>
                </div>
                <span className="rounded-full bg-sky-100 px-2 py-0.5 text-xs font-medium text-sky-800">waiting {waiting(q.submittedAt, today)}</span>
              </div>
              <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm text-zinc-800">
                {totalsText(q.totals).map((t) => (
                  <span key={t}>{t}</span>
                ))}
              </div>
              <div className="mt-2 flex flex-wrap gap-2 text-xs">
                {q.warnings ? <span className="rounded bg-amber-100 px-1.5 py-0.5 font-medium text-amber-900">{q.warnings} price warning{q.warnings === 1 ? "" : "s"}</span> : null}
                {q.reviewFlags ? <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-zinc-700">{q.reviewFlags} item{q.reviewFlags === 1 ? "" : "s"} checked by salesperson</span> : null}
                {q.validUntil < today ? <span className="rounded bg-red-100 px-1.5 py-0.5 font-medium text-red-800">validity expired</span> : null}
                {mine ? <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-zinc-700">prepared by you</span> : null}
                {q.isTest ? <span className="rounded bg-amber-50 px-1.5 py-0.5 text-amber-800">test</span> : null}
              </div>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

export default function ApprovalsPage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">Approvals</h1>
        <p className="mt-1 text-sm text-zinc-600">Versions waiting for a decision, oldest first. Each one shows the exact PDF and email the client will receive.</p>
      </div>
      <Suspense fallback={<div className="h-32 animate-pulse rounded-xl bg-zinc-100" aria-label="Loading approvals" />}>
        <Queue />
      </Suspense>
    </div>
  );
}
