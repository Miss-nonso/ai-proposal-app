"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { hasRole, lookupCurrentUser } from "@/lib/auth";
import { accountMailContext, sendAccountEmail, testModeOn, type AccountMailContext, type AccountMailResult } from "@/lib/accounts/send";
import { generateTempPassword, inviteEmail, resetEmail, resetUrl } from "@/lib/accounts/password";
import { allowedInTestMode } from "@/lib/alerts/content";
import { serverEnv } from "@/lib/env";
import { reportError } from "@/lib/errors";
import { isValidEmail } from "@/lib/intake/email";
import { newLinkToken } from "@/lib/links/token";
import { createServiceClient } from "@/lib/supabase/admin";

export type AccountActionResult = { ok: boolean; message: string; reference?: string };

const ROLES = ["salesperson", "manager", "admin"] as const;

async function adminOnly(area: string) {
  try {
    const c = await lookupCurrentUser();
    if (c.status !== "ok" || !hasRole(c.user, "admin")) return { ok: false as const, r: { ok: false, message: "Only an admin can manage accounts." } };
    return { ok: true as const, c };
  } catch (err) {
    const rep = await reportError(err, { area });
    return { ok: false as const, r: { ok: false, message: "The service is unavailable. Nothing changed; try again shortly.", reference: rep.reference } };
  }
}

/** Refuses before anything changes when no email could go to this address. */
function mailBlocked(ctx: AccountMailContext, email: string): string | null {
  if (!allowedInTestMode(ctx.testMode, email)) {
    return "Test mode is on and this address isn’t on the allow-list (Admin → Settings). Nothing was changed.";
  }
  return null;
}

function mailFailure(m: Exclude<AccountMailResult, { ok: true }>): string {
  if (m.reason === "not_configured") return "email isn’t set up on the server";
  if (m.reason === "test_mode") return "test mode blocked the address";
  return "the mail server refused it";
}

function expiresText(ctx: AccountMailContext): string {
  return new Date(Date.now() + 3 * 24 * 3600 * 1000).toLocaleString("en-GB", { timeZone: ctx.timeZone, dateStyle: "long", timeStyle: "short" });
}

const inviteSchema = z.object({
  email: z.string().trim().toLowerCase().max(320),
  fullName: z.string().trim().min(1, "Enter the person’s name.").max(200),
  jobTitle: z.string().trim().max(200),
  roles: z.array(z.enum(ROLES)).min(1, "Choose at least one role."),
});

/** Creates the login account with a temporary password, records the invite, and emails it. */
export async function inviteUser(input: unknown): Promise<AccountActionResult> {
  const parsed = inviteSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Something on this page was out of date or incomplete. Refresh the page and try again." };
  const d = parsed.data;
  if (!isValidEmail(d.email)) return { ok: false, message: "Enter a valid email address." };
  const a = await adminOnly("accounts.invite.auth");
  if (!a.ok) return a.r;

  let ctx: AccountMailContext;
  try {
    ctx = await accountMailContext();
  } catch (err) {
    const rep = await reportError(err, { area: "accounts.invite.settings", userId: a.c.user.id });
    return { ok: false, message: "Settings could not be read. Nothing was changed.", reference: rep.reference };
  }
  const blocked = mailBlocked(ctx, d.email);
  if (blocked) return { ok: false, message: blocked };

  const service = createServiceClient();
  const temp = generateTempPassword();
  const { data: created, error: cErr } = await service.auth.admin.createUser({
    email: d.email,
    password: temp,
    email_confirm: true,
    user_metadata: { full_name: d.fullName },
    app_metadata: { app_invite: true },
  });
  if (cErr || !created.user) {
    if (cErr && (cErr.code === "email_exists" || cErr.status === 422 || /already/i.test(cErr.message))) {
      return { ok: false, message: "An account with this email already exists." };
    }
    const rep = await reportError(cErr ?? new Error("createUser returned no user"), { area: "accounts.invite.create", userId: a.c.user.id });
    return { ok: false, message: "The account could not be created. Nothing was sent.", reference: rep.reference };
  }

  const { error: fErr } = await a.c.supabase.rpc("admin_finish_invite", {
    p_user_id: created.user.id,
    p_roles: d.roles,
    p_full_name: d.fullName,
    p_job_title: d.jobTitle,
  });
  if (fErr) {
    // Undo the login account so the address can be invited again.
    const { error: delErr } = await service.auth.admin.deleteUser(created.user.id);
    const rep = await reportError(fErr, {
      area: "accounts.invite.finish",
      userId: a.c.user.id,
      details: { newUserId: created.user.id, cleanedUp: !delErr },
    });
    const known = ["42501", "22023", "PX409"].includes(fErr.code ?? "");
    return { ok: false, message: `${known ? fErr.message : "The invite could not be recorded."} Nothing was sent.`, reference: known ? undefined : rep.reference };
  }

  const mail = inviteEmail({
    name: d.fullName,
    email: d.email,
    tempPassword: temp,
    baseUrl: serverEnv().APP_BASE_URL,
    company: ctx.company,
    expiresText: expiresText(ctx),
    testMode: testModeOn(ctx),
    resend: false,
  });
  const sent = await sendAccountEmail(ctx, { name: d.fullName, email: d.email }, mail, "invite");
  revalidatePath("/admin");
  if (!sent.ok) {
    const rep = await reportError(sent.error ?? new Error(sent.reason), {
      area: "accounts.invite.email",
      userId: a.c.user.id,
      details: { newUserId: created.user.id, reason: sent.reason, smtp: sent.detail ?? "" },
    });
    return { ok: false, message: `The account was created, but the invite email failed (${mailFailure(sent)}). Use “Resend invite”.`, reference: rep.reference };
  }
  return { ok: true, message: `Invite sent to ${d.email}. The temporary password works until ${expiresText(ctx)}.` };
}

const idSchema = z.object({ userId: z.uuid() });

async function targetProfile(userId: string) {
  const { data, error } = await createServiceClient().from("profiles").select("id, email, full_name").eq("id", userId).maybeSingle();
  if (error) throw error;
  return data as { id: string; email: string; full_name: string } | null;
}

/** Issues a new temporary password to someone who hasn't signed in yet, and emails it. */
export async function resendInvite(input: unknown): Promise<AccountActionResult> {
  const parsed = idSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Something on this page was out of date or incomplete. Refresh the page and try again." };
  const a = await adminOnly("accounts.resend.auth");
  if (!a.ok) return a.r;

  let ctx: AccountMailContext;
  let p;
  try {
    [ctx, p] = await Promise.all([accountMailContext(), targetProfile(parsed.data.userId)]);
  } catch (err) {
    const rep = await reportError(err, { area: "accounts.resend.load", userId: a.c.user.id });
    return { ok: false, message: "Settings could not be read. Nothing was changed.", reference: rep.reference };
  }
  if (!p) return { ok: false, message: "User not found." };
  const blocked = mailBlocked(ctx, p.email);
  if (blocked) return { ok: false, message: blocked };

  // The database checks the account is still waiting for its first sign-in before
  // any password is replaced.
  const { error: rErr } = await a.c.supabase.rpc("admin_resend_invite", { p_user_id: p.id });
  if (rErr) {
    if (["42501", "22023", "PX409"].includes(rErr.code ?? "")) return { ok: false, message: rErr.message };
    const rep = await reportError(rErr, { area: "accounts.resend.rpc", userId: a.c.user.id, details: { target: p.id } });
    return { ok: false, message: "Nothing was changed; try again.", reference: rep.reference };
  }
  const temp = generateTempPassword();
  const { error: uErr } = await createServiceClient().auth.admin.updateUserById(p.id, { password: temp });
  if (uErr) {
    const rep = await reportError(uErr, { area: "accounts.resend.password", userId: a.c.user.id, details: { target: p.id } });
    return { ok: false, message: "The new temporary password could not be set, so nothing was emailed. Try again.", reference: rep.reference };
  }
  const mail = inviteEmail({
    name: p.full_name,
    email: p.email,
    tempPassword: temp,
    baseUrl: serverEnv().APP_BASE_URL,
    company: ctx.company,
    expiresText: expiresText(ctx),
    testMode: testModeOn(ctx),
    resend: true,
  });
  const sent = await sendAccountEmail(ctx, { name: p.full_name, email: p.email }, mail, "invite");
  revalidatePath("/admin");
  if (!sent.ok) {
    const rep = await reportError(sent.error ?? new Error(sent.reason), {
      area: "accounts.resend.email",
      userId: a.c.user.id,
      details: { target: p.id, reason: sent.reason, smtp: sent.detail ?? "" },
    });
    return { ok: false, message: `A new temporary password was set, but the email failed (${mailFailure(sent)}). Try “Resend invite” again.`, reference: rep.reference };
  }
  return { ok: true, message: `New temporary password sent to ${p.email}. The old one no longer works.` };
}

/** Emails a one-time reset link (30 minutes) to an active account. */
export async function sendResetLink(input: unknown): Promise<AccountActionResult> {
  const parsed = idSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Something on this page was out of date or incomplete. Refresh the page and try again." };
  const a = await adminOnly("accounts.reset_admin.auth");
  if (!a.ok) return a.r;

  let ctx: AccountMailContext;
  let p;
  try {
    [ctx, p] = await Promise.all([accountMailContext(), targetProfile(parsed.data.userId)]);
  } catch (err) {
    const rep = await reportError(err, { area: "accounts.reset_admin.load", userId: a.c.user.id });
    return { ok: false, message: "Settings could not be read. Nothing was changed.", reference: rep.reference };
  }
  if (!p) return { ok: false, message: "User not found." };
  const blocked = mailBlocked(ctx, p.email);
  if (blocked) return { ok: false, message: blocked };

  const { token, hash } = newLinkToken();
  const { error } = await a.c.supabase.rpc("admin_send_password_reset", { p_user_id: p.id, p_token_hash: hash });
  if (error) {
    if (["42501", "22023", "PX409"].includes(error.code ?? "")) return { ok: false, message: error.message };
    const rep = await reportError(error, { area: "accounts.reset_admin.rpc", userId: a.c.user.id, details: { target: p.id } });
    return { ok: false, message: "Nothing was sent; try again.", reference: rep.reference };
  }
  const mail = resetEmail({ name: p.full_name, url: resetUrl(serverEnv().APP_BASE_URL, token), company: ctx.company, sentByAdmin: true, testMode: testModeOn(ctx) });
  const sent = await sendAccountEmail(ctx, { name: p.full_name, email: p.email }, mail, "reset");
  if (!sent.ok) {
    const rep = await reportError(sent.error ?? new Error(sent.reason), {
      area: "accounts.reset_admin.email",
      userId: a.c.user.id,
      details: { target: p.id, reason: sent.reason, smtp: sent.detail ?? "" },
    });
    return { ok: false, message: `The reset link email failed (${mailFailure(sent)}). Try again.`, reference: rep.reference };
  }
  return { ok: true, message: `Reset link sent to ${p.email}. It works once, for 30 minutes.` };
}
