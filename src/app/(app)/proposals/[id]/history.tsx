import type { UserClient } from "@/lib/ai/run";
import { createServiceClient } from "@/lib/supabase/admin";

const LIMIT = 300;
const FIRST = 12;

type EventRow = { id: number; occurred_at: string; actor_id: string | null; event_type: string; summary: string };

/** The append-only log for one proposal, newest first (row-level security applies). */
export async function ProposalHistory({ supabase, proposalId, timeZone }: { supabase: UserClient; proposalId: string; timeZone: string }) {
  const { data, error } = await supabase
    .from("events")
    .select("id, occurred_at, actor_id, event_type, summary")
    .eq("proposal_id", proposalId)
    .order("occurred_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(LIMIT);
  if (error) throw error;
  const events = (data ?? []) as EventRow[];

  const actorIds = [...new Set(events.map((e) => e.actor_id).filter((x): x is string => !!x))];
  const names = new Map<string, string>();
  if (actorIds.length) {
    const { data: people, error: pErr } = await createServiceClient().from("profiles").select("id, full_name").in("id", actorIds);
    if (pErr) throw pErr;
    for (const p of people ?? []) names.set(p.id as string, p.full_name as string);
  }

  const fmt = (iso: string) => new Date(iso).toLocaleString("en-GB", { timeZone, dateStyle: "medium", timeStyle: "short" });
  const row = (e: EventRow) => (
    <li key={e.id} className="grid gap-0.5 py-2 sm:grid-cols-[10.5rem_1fr] sm:gap-3">
      <time dateTime={e.occurred_at} className="text-xs text-zinc-500 sm:pt-0.5">
        {fmt(e.occurred_at)}
      </time>
      <div className="min-w-0 text-sm">
        <p className="break-words text-zinc-900">{e.summary}</p>
        <p className="text-xs text-zinc-500">
          {e.actor_id ? (names.get(e.actor_id) ?? "Unknown user") : "System"} · <span className="font-mono">{e.event_type}</span>
        </p>
      </div>
    </li>
  );

  return (
    <section className="space-y-3 rounded-xl border border-zinc-200 bg-white p-5" aria-labelledby="history-heading">
      <div>
        <h2 id="history-heading" className="text-base font-semibold text-zinc-900">
          History
        </h2>
        <p className="text-sm text-zinc-500">
          Every recorded action on this proposal, newest first. The log can’t be edited or deleted by anyone.
          {events.length >= LIMIT ? ` Showing the latest ${LIMIT}.` : ""}
        </p>
      </div>
      {events.length === 0 ? (
        <p className="text-sm text-zinc-500">Nothing recorded yet.</p>
      ) : (
        <>
          <ul className="divide-y divide-zinc-100">{events.slice(0, FIRST).map(row)}</ul>
          {events.length > FIRST ? (
            <details>
              <summary className="cursor-pointer text-sm text-zinc-700 hover:text-zinc-900">Show {events.length - FIRST} older entries</summary>
              <ul className="mt-2 divide-y divide-zinc-100">{events.slice(FIRST).map(row)}</ul>
            </details>
          ) : null}
        </>
      )}
    </section>
  );
}
