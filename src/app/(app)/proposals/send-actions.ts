"use server";

import { z } from "zod";
import { lookupCurrentUser } from "@/lib/auth";
import { sendApprovedVersion, type SendResult } from "@/lib/delivery/send";
import { reportError } from "@/lib/errors";
import { isValidEmail } from "@/lib/intake/email";

/** Sends one approved version to its approved recipient (everything is checked again on the server). */
export async function sendVersion(input: unknown): Promise<SendResult> {
  const parsed = z.object({ versionId: z.uuid(), pdfSha256: z.string().regex(/^[0-9a-f]{64}$/) }).safeParse(input);
  if (!parsed.success) return { ok: false, state: "refused", message: "Something on this page was out of date or incomplete. Refresh the page and try again." };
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

type OutcomeResult = { ok: boolean; message: string; reference?: string; stale?: boolean; versionId?: string };

async function signedIn(area: string): Promise<
  { ok: true; c: Extract<Awaited<ReturnType<typeof lookupCurrentUser>>, { status: "ok" }> } | { ok: false; r: OutcomeResult }
> {
  try {
    const c = await lookupCurrentUser();
    if (c.status === "ok") return { ok: true, c };
    return { ok: false, r: { ok: false, message: c.status === "disabled" ? "Your account is disabled. Contact your administrator." : "You are signed out. Sign in again, then retry." } };
  } catch (err) {
    const rep = await reportError(err, { area });
    return { ok: false, r: { ok: false, message: "The service is unavailable. Nothing changed; try again shortly.", reference: rep.reference } };
  }
}

/** Database refusals with a message meant for the user; anything else is reported. */
async function rpcFailure(error: { code?: string; message: string }, area: string, userId: string, details: Record<string, unknown>): Promise<OutcomeResult> {
  if (error.code === "PX409") return { ok: false, stale: true, message: error.message };
  if (error.code === "22023") return { ok: false, message: error.message };
  if (error.code === "42501") {
    return { ok: false, message: /^Only /.test(error.message) ? error.message : "You can’t do this (your access may have changed)." };
  }
  const rep = await reportError(error, { area, userId, details });
  return { ok: false, message: `${rep.message} Nothing changed; you can try again.`, reference: rep.reference };
}

/** Records a bounce (from the bounce email in the sending mailbox). */
export async function recordBounce(input: unknown): Promise<OutcomeResult> {
  const parsed = z.object({ deliveryId: z.uuid(), note: z.string().max(1000) }).safeParse(input);
  if (!parsed.success) return { ok: false, message: "The note is too long: keep it under 1,000 characters, then save again." };
  const s = await signedIn("delivery.bounce.auth");
  if (!s.ok) return s.r;
  const { error } = await s.c.supabase.rpc("record_bounce", { p_delivery_id: parsed.data.deliveryId, p_note: parsed.data.note });
  if (error) return rpcFailure(error, "delivery.bounce", s.c.user.id, { deliveryId: parsed.data.deliveryId });
  return { ok: true, message: "Bounce recorded. The owner and admins were alerted. A corrected address needs a new approval." };
}

/** Resolves an unconfirmed send after a person checked the Sent folder. */
export async function resolveDelivery(input: unknown): Promise<OutcomeResult> {
  const parsed = z.object({ deliveryId: z.uuid(), wasSent: z.boolean(), note: z.string().max(1000) }).safeParse(input);
  if (!parsed.success) return { ok: false, message: "The note is too long: keep it under 1,000 characters, then save again." };
  const s = await signedIn("delivery.resolve.auth");
  if (!s.ok) return s.r;
  const d = parsed.data;
  const { error } = await s.c.supabase.rpc("resolve_delivery", { p_delivery_id: d.deliveryId, p_was_sent: d.wasSent, p_note: d.note });
  if (error) return rpcFailure(error, "delivery.resolve", s.c.user.id, { deliveryId: d.deliveryId });
  return {
    ok: true,
    message: d.wasSent ? "Marked as sent." : "Marked as not sent. It can be sent again from the version page.",
  };
}

/** Creates a new version with the same PDF for a corrected address (needs a new approval). */
export async function readdressVersion(input: unknown): Promise<OutcomeResult> {
  const parsed = z.object({ versionId: z.uuid(), email: z.string().max(320), confirm: z.string().max(320) }).safeParse(input);
  if (!parsed.success) return { ok: false, message: "Something on this page was out of date or incomplete. Refresh the page and try again." };
  const s = await signedIn("version.readdress.auth");
  if (!s.ok) return s.r;
  const d = parsed.data;
  if (!isValidEmail(d.email)) return { ok: false, message: "Enter a valid email address (no commas, semicolons, quotes or angle brackets)." };
  const { data, error } = await s.c.supabase.rpc("readdress_version", { p_version_id: d.versionId, p_email: d.email, p_email_confirm: d.confirm });
  if (error) return rpcFailure(error, "version.readdress", s.c.user.id, { versionId: d.versionId });
  return { ok: true, versionId: data as string, message: "New version created with the same PDF and the corrected address. It needs approval before sending." };
}

export async function revokeLink(input: unknown): Promise<OutcomeResult> {
  const parsed = z.object({ linkId: z.uuid() }).safeParse(input);
  if (!parsed.success) return { ok: false, message: "Something on this page was out of date or incomplete. Refresh the page and try again." };
  const s = await signedIn("link.revoke.auth");
  if (!s.ok) return s.r;
  const { error } = await s.c.supabase.rpc("revoke_link", { p_link_id: parsed.data.linkId });
  if (error) return rpcFailure(error, "link.revoke", s.c.user.id, { linkId: parsed.data.linkId });
  return { ok: true, message: "Link revoked. The client now sees “no longer available”." };
}
