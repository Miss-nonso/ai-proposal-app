"use server";

import { z } from "zod";
import { lookupCurrentUser } from "@/lib/auth";
import { reportError } from "@/lib/errors";

/** Marks the signed-in person's alerts as read (all of them when no IDs are given). */
export async function markAlertsRead(input: unknown): Promise<{ ok: boolean; message: string; reference?: string }> {
  const parsed = z.object({ ids: z.array(z.uuid()).max(200).nullable() }).safeParse(input);
  if (!parsed.success) return { ok: false, message: "Something on this page was out of date or incomplete. Refresh the page and try again." };
  try {
    const c = await lookupCurrentUser();
    if (c.status !== "ok") return { ok: false, message: "You are signed out. Sign in again." };
    const { error } = await c.supabase.rpc("mark_alerts_read", { p_ids: parsed.data.ids });
    if (error) throw error;
    return { ok: true, message: "Marked as read." };
  } catch (err) {
    const rep = await reportError(err, { area: "alerts.read" });
    return { ok: false, message: "Couldn’t update the alerts. Try again.", reference: rep.reference };
  }
}
