import { NextResponse, connection } from "next/server";
import { sendPendingAlertEmails } from "@/lib/alerts/send";
import { cronAuthFailure } from "@/lib/cron/auth";
import { reportError } from "@/lib/errors";
import { createServiceClient } from "@/lib/supabase/admin";

export const maxDuration = 60;

/**
 * Daily Vercel Cron: runs the same checks as the 5-minute database job (a
 * fallback if that job stops), sends waiting alert emails, and keeps the free
 * database active.
 */
export async function GET(request: Request) {
  await connection();
  const denied = cronAuthFailure(request);
  if (denied) return NextResponse.json({ error: denied === 401 ? "Unauthorized" : "Not configured" }, { status: denied });
  try {
    const { data: checks, error } = await createServiceClient().rpc("run_scheduled_checks");
    if (error) throw error;
    const emails = await sendPendingAlertEmails();
    return NextResponse.json({ checks, emails }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    const rep = await reportError(err, { area: "cron.daily" });
    return NextResponse.json({ error: "failed", reference: rep.reference }, { status: 500 });
  }
}
