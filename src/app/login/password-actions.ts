"use server";

import { headers } from "next/headers";
import { after } from "next/server";
import { z } from "zod";
import { accountMailContext, sendAccountEmail, testModeOn } from "@/lib/accounts/send";
import { passwordProblem, resetEmail, resetUrl } from "@/lib/accounts/password";
import { serverEnv } from "@/lib/env";
import { reportError } from "@/lib/errors";
import { hashLinkToken, newLinkToken } from "@/lib/links/token";
import { allowRequest, RATE_LIMITS } from "@/lib/rate-limit";
import { createServiceClient } from "@/lib/supabase/admin";

export type PasswordFormState = { error?: string; reference?: string; done?: string };

async function clientIp(): Promise<string> {
  const h = await headers();
  return (h.get("x-forwarded-for") ?? "").split(",")[0]?.trim() || "unknown";
}

const SAME_REPLY =
  "If an active account uses that address, a link to choose a new password is on its way. It works once, for 30 minutes. Check spam if it doesn’t arrive.";

/**
 * "Forgot password?": the same reply whether or not the address has an account.
 * The email is sent after the response, so the reply takes as long either way.
 */
export async function requestPasswordReset(_prev: PasswordFormState, formData: FormData): Promise<PasswordFormState> {
  const parsed = z.email().max(320).safeParse(String(formData.get("email") ?? "").trim().toLowerCase());
  if (!parsed.success) return { error: "Enter a valid email address." };
  const email = parsed.data;
  const ip = await clientIp();
  try {
    const [ipOk, emailOk] = await Promise.all([
      allowRequest(`reset:ip:${ip}`, RATE_LIMITS.resetRequestPerIp),
      allowRequest(`reset:email:${email}`, RATE_LIMITS.resetRequestPerEmail),
    ]);
    if (!ipOk || !emailOk) return { error: "Too many reset requests. Please wait an hour and try again." };
  } catch (err) {
    const rep = await reportError(err, { area: "accounts.reset_request.rate_limit", path: "/login/forgot" });
    return { error: "Password reset is temporarily unavailable. Please try again shortly.", reference: rep.reference };
  }

  const { token, hash } = newLinkToken();
  const { data, error } = await createServiceClient().rpc("request_password_reset", { p_email: email, p_token_hash: hash });
  if (error) {
    const rep = await reportError(error, { area: "accounts.reset_request.rpc", path: "/login/forgot" });
    return { error: "Password reset is temporarily unavailable. Please try again shortly.", reference: rep.reference };
  }
  const row = ((data ?? []) as Array<{ user_id: string; email: string; full_name: string }>)[0];
  if (row) {
    after(async () => {
      try {
        const ctx = await accountMailContext();
        const mail = resetEmail({ name: row.full_name, url: resetUrl(serverEnv().APP_BASE_URL, token), company: ctx.company, sentByAdmin: false, testMode: testModeOn(ctx) });
        const sent = await sendAccountEmail(ctx, { name: row.full_name, email: row.email }, mail, "reset");
        if (!sent.ok) {
          await reportError(sent.error ?? new Error(sent.reason), {
            area: "accounts.reset_request.email",
            userId: row.user_id,
            details: { reason: sent.reason, smtp: sent.detail ?? "" },
          });
        }
      } catch (err) {
        await reportError(err, { area: "accounts.reset_request.email", userId: row.user_id });
      }
    });
  }
  return { done: SAME_REPLY };
}

const resetSchema = z.object({ token: z.string().max(100), password: z.string().max(500), confirm: z.string().max(500) });

/** Sets a new password from an emailed link. The link is used up here, not when the page is opened. */
export async function resetPassword(_prev: PasswordFormState, formData: FormData): Promise<PasswordFormState> {
  const parsed = resetSchema.safeParse({ token: formData.get("token"), password: formData.get("password"), confirm: formData.get("confirm") });
  if (!parsed.success) return { error: "Something on this page was out of date or incomplete. Refresh the page and try again." };
  const { token, password, confirm } = parsed.data;
  const hash = hashLinkToken(token);
  if (!hash) return { error: "This reset link isn’t valid. Ask for a new one." };
  if (password !== confirm) return { error: "The two passwords don’t match." };

  const ip = await clientIp();
  try {
    if (!(await allowRequest(`reset_submit:ip:${ip}`, RATE_LIMITS.resetSubmitPerIp))) {
      return { error: "Too many attempts. Please wait 15 minutes and try again." };
    }
  } catch (err) {
    const rep = await reportError(err, { area: "accounts.reset.rate_limit", path: "/login/reset" });
    return { error: "Password reset is temporarily unavailable. Nothing changed.", reference: rep.reference };
  }

  const service = createServiceClient();
  // Check the password against the account's email before the link is used up.
  const { data: link, error: lErr } = await service
    .from("password_resets")
    .select("user_id, profiles!password_resets_user_id_fkey (email)")
    .eq("token_hash", hash)
    .maybeSingle();
  if (lErr) {
    const rep = await reportError(lErr, { area: "accounts.reset.lookup", path: "/login/reset" });
    return { error: "Password reset is temporarily unavailable. Nothing changed.", reference: rep.reference };
  }
  const prof = (link as { profiles?: { email?: string } | null } | null)?.profiles;
  const problem = passwordProblem(password, { email: prof?.email ?? "" });
  if (problem) return { error: problem };

  const { data: userId, error } = await service.rpc("use_password_reset", { p_token_hash: hash });
  if (error) {
    if (error.code === "PX409") return { error: error.message };
    const rep = await reportError(error, { area: "accounts.reset.use", path: "/login/reset" });
    return { error: "Password reset is temporarily unavailable. Nothing changed.", reference: rep.reference };
  }
  const { error: uErr } = await service.auth.admin.updateUserById(userId as string, { password });
  if (uErr) {
    const rep = await reportError(uErr, { area: "accounts.reset.set_password", userId: userId as string, path: "/login/reset" });
    return {
      error: "The link was used, but the new password couldn’t be saved, so your old password still works. Ask for a new link.",
      reference: rep.reference,
    };
  }
  return { done: "Your password was changed and you were signed out everywhere. Sign in with the new password." };
}
