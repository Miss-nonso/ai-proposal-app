"use server";

import { z } from "zod";
import { lookupCurrentUser } from "@/lib/auth";
import { sendApprovedVersion, type SendResult } from "@/lib/delivery/send";
import { reportError } from "@/lib/errors";

/** Sends one approved version to its approved recipient (everything is checked again on the server). */
export async function sendVersion(input: unknown): Promise<SendResult> {
  const parsed = z.object({ versionId: z.uuid(), pdfSha256: z.string().regex(/^[0-9a-f]{64}$/) }).safeParse(input);
  if (!parsed.success) return { ok: false, state: "refused", message: "Invalid request." };
  let c;
  try {
    c = await lookupCurrentUser();
  } catch (err) {
    const rep = await reportError(err, { area: "delivery.auth" });
    return { ok: false, state: "refused", message: "The service is unavailable. Nothing was sent; try again shortly.", reference: rep.reference };
  }
  if (c.status === "disabled") return { ok: false, state: "refused", message: "Your account is disabled. Nothing was sent." };
  if (c.status !== "ok") return { ok: false, state: "refused", message: "You are signed out. Sign in again; nothing was sent." };
  try {
    return await sendApprovedVersion(c.supabase, c.user.id, parsed.data.versionId, parsed.data.pdfSha256);
  } catch (err) {
    const rep = await reportError(err, { area: "delivery.send.unexpected", userId: c.user.id, details: { versionId: parsed.data.versionId } });
    return {
      ok: false,
      state: "not_confirmed",
      message: `Something went wrong after the email was handed to the mail server. Check the Sent folder before doing anything else. Reference ${rep.reference}.`,
      reference: rep.reference,
    };
  }
}
