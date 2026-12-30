import { NextResponse, connection } from "next/server";
import { sendPendingAlertEmails } from "@/lib/alerts/send";
import { cronAuthFailure } from "@/lib/cron/auth";
import { reportError } from "@/lib/errors";

export const maxDuration = 60;

/** Called by the database (pg_cron + pg_net) when alert emails are waiting. */
export async function POST(request: Request) {
  await connection();
  const denied = cronAuthFailure(request);
  if (denied) return NextResponse.json({ error: denied === 401 ? "Unauthorized" : "Not configured" }, { status: denied });
  try {
    const run = await sendPendingAlertEmails();
    return NextResponse.json(run, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    const rep = await reportError(err, { area: "cron.alerts" });
    return NextResponse.json({ error: "failed", reference: rep.reference }, { status: 500 });
  }
}
