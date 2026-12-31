import { connection } from "next/server";
import { hasRole, lookupCurrentUser } from "@/lib/auth";
import { reportError } from "@/lib/errors";
import { fileStamp, toCsv } from "@/lib/export/csv";
import { EVENT_EXPORT_LIMIT, EVENT_PERIODS, EVENTS_HEADER, eventCsvRows, type EventRow } from "@/lib/export/rows";
import { createServiceClient } from "@/lib/supabase/admin";

function text(status: number, message: string) {
  return new Response(message, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
}

/**
 * The event log as CSV for the last 7, 30, 90 or 365 days (?days=). Managers
 * and admins only; row-level security decides which events load. Summaries
 * only: event details are not exported. Logged before the file is served.
 */
export async function GET(req: Request) {
  await connection(); // always per request: it depends on who is signed in
  let userId: string | undefined;
  try {
    const lookup = await lookupCurrentUser();
    if (lookup.status !== "ok") return text(401, "Sign in to export.");
    userId = lookup.user.id;
    if (!hasRole(lookup.user, "manager")) return text(403, "Only a manager or admin can export the event log.");
    const supabase = lookup.supabase;

    const days = Number(new URL(req.url).searchParams.get("days") ?? "30");
    if (!(EVENT_PERIODS as readonly number[]).includes(days)) return text(400, `Choose a period of ${EVENT_PERIODS.join(", ")} days.`);
    const since = new Date(Date.now() - days * 86_400_000).toISOString();

    const [eventsRes, tzRes] = await Promise.all([
      supabase
        .from("events")
        .select("id, occurred_at, event_type, summary, actor_id, proposal_id")
        .gte("occurred_at", since)
        .order("id", { ascending: true })
        .limit(EVENT_EXPORT_LIMIT + 1),
      supabase.from("app_settings").select("value").eq("key", "business_timezone").maybeSingle(),
    ]);
    if (eventsRes.error) throw eventsRes.error;
    if (tzRes.error) throw tzRes.error;
    const events = (eventsRes.data ?? []) as EventRow[];
    if (events.length > EVENT_EXPORT_LIMIT) {
      return text(413, `More than ${EVENT_EXPORT_LIMIT.toLocaleString("en-US")} events in this period. Choose a shorter period.`);
    }
    const timeZone = typeof tzRes.data?.value === "string" ? tzRes.data.value : "Africa/Lagos";

    // Names of the people in these events (profiles are private under RLS) and proposal references.
    const actorIds = [...new Set(events.map((e) => e.actor_id).filter((x): x is string => !!x))];
    const proposalIds = [...new Set(events.map((e) => e.proposal_id).filter((x): x is string => !!x))];
    const names = new Map<string, string>();
    const references = new Map<string, string>();
    const service = createServiceClient();
    for (let i = 0; i < actorIds.length; i += 200) {
      const { data, error } = await service.from("profiles").select("id, full_name").in("id", actorIds.slice(i, i + 200));
      if (error) throw error;
      for (const p of data ?? []) names.set(p.id as string, p.full_name as string);
    }
    for (let i = 0; i < proposalIds.length; i += 200) {
      const { data, error } = await supabase.from("proposals").select("id, reference").in("id", proposalIds.slice(i, i + 200));
      if (error) throw error;
      for (const p of data ?? []) references.set(p.id as string, p.reference as string);
    }

    const { error: logErr } = await supabase.rpc("log_export", { p_kind: "events", p_rows: events.length, p_filters: { days } });
    if (logErr) {
      if (logErr.code === "42501") return text(403, "Only a manager or admin can export the event log.");
      throw logErr;
    }

    const csv = toCsv(EVENTS_HEADER, eventCsvRows(events, names, references, timeZone));
    return new Response(csv, {
      status: 200,
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="event-log-${days}d-${fileStamp(timeZone)}.csv"`,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (err) {
    const r = await reportError(err, { area: "export.events", userId, path: "/api/export/events" });
    return text(500, `${r.message} Nothing was exported. Reference: ${r.reference}`);
  }
}
