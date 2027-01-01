"use server";

import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import { lookupCurrentUser } from "@/lib/auth";
import { passwordProblem } from "@/lib/accounts/password";
import { serverEnv } from "@/lib/env";
import { reportError } from "@/lib/errors";
import { allowRequest, RATE_LIMITS } from "@/lib/rate-limit";
import { createServiceClient } from "@/lib/supabase/admin";

export type ChangeState = { error?: string; reference?: string; done?: boolean };

const schema = z.object({ current: z.string().min(1).max(500), password: z.string().max(500), confirm: z.string().max(500) });

/**
 * Changes the signed-in user's password (required after an invite, or by choice).
 * The current password is checked first; the database then clears any required
 * change and signs out the user's other sessions, logged in one transaction.
 */
export async function changePassword(_prev: ChangeState, formData: FormData): Promise<ChangeState> {
  const parsed = schema.safeParse({ current: formData.get("current"), password: formData.get("password"), confirm: formData.get("confirm") });
  if (!parsed.success) return { error: "Enter your current password and the new one twice." };
  const { current, password, confirm } = parsed.data;

  let c;
  try {
    c = await lookupCurrentUser();
  } catch (err) {
    const rep = await reportError(err, { area: "accounts.change.auth", path: "/account/password" });
    return { error: "The service is unavailable. Nothing changed; try again shortly.", reference: rep.reference };
  }
  if (c.status === "signed_out") return { error: "You are signed out. Sign in again." };
  if (c.status === "disabled") return { error: "Your account is disabled. Contact your administrator." };
  if (c.status === "password_change_required" && c.expired) {
    return { error: "Your temporary password has expired. Ask your administrator to send a new one." };
  }
  const { user, supabase } = c;

  if (password !== confirm) return { error: "The two new passwords don’t match." };
  const problem = passwordProblem(password, { email: user.email, current });
  if (problem) return { error: problem };

  try {
    if (!(await allowRequest(`pwchange:user:${user.id}`, RATE_LIMITS.passwordChangePerUser))) {
      return { error: "Too many attempts. Please wait 15 minutes and try again." };
    }
  } catch (err) {
    const rep = await reportError(err, { area: "accounts.change.rate_limit", userId: user.id });
    return { error: "The service is unavailable. Nothing changed; try again shortly.", reference: rep.reference };
  }

  // Check the current password with a throwaway client (its session is signed out
  // by complete_password_change below, with the user's other sessions).
  const env = serverEnv();
  const verifier = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const { error: vErr } = await verifier.auth.signInWithPassword({ email: user.email, password: current });
  if (vErr) {
    if (vErr.status === undefined || vErr.status >= 500) {
      const rep = await reportError(vErr, { area: "accounts.change.verify", userId: user.id });
      return { error: "The service is unavailable. Nothing changed; try again shortly.", reference: rep.reference };
    }
    return { error: "Your current password is incorrect." };
  }

  const { error: uErr } = await createServiceClient().auth.admin.updateUserById(user.id, { password });
  if (uErr) {
    if (uErr.status === 422) return { error: `The password was refused: ${uErr.message}` };
    const rep = await reportError(uErr, { area: "accounts.change.set_password", userId: user.id });
    return { error: "The password could not be changed. Nothing changed; try again.", reference: rep.reference };
  }

  const { error: rErr } = await supabase.rpc("complete_password_change");
  if (rErr) {
    const rep = await reportError(rErr, { area: "accounts.change.complete", userId: user.id });
    return {
      error: "Your new password was saved, but finishing the change failed. Try again, entering the new password as the current one.",
      reference: rep.reference,
    };
  }
  return { done: true };
}
