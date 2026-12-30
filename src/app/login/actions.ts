"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { reportError } from "@/lib/errors";
import { allowRequest, RATE_LIMITS } from "@/lib/rate-limit";
import { createUserClient } from "@/lib/supabase/server";

export type LoginState = {
  error?: string;
  reference?: string;
  /** The error report itself could not be saved (usually a server setting problem). */
  unrecorded?: boolean;
  email?: string;
};

const loginSchema = z.object({
  email: z.email().max(320).transform((v) => v.trim().toLowerCase()),
  password: z.string().min(1).max(200),
  next: z.string().max(500).optional(),
});

/** Only allow redirects to a path inside this app. */
function safeNextPath(next: string | undefined): string {
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return "/";
  if (next.startsWith("/login") || next.startsWith("/auth/")) return "/";
  return next;
}

export async function signIn(_prev: LoginState, formData: FormData): Promise<LoginState> {
  const parsed = loginSchema.safeParse({
    email: formData.get("email"),
    password: formData.get("password"),
    next: formData.get("next") ?? undefined,
  });
  const typedEmail = String(formData.get("email") ?? "").slice(0, 320);
  if (!parsed.success) {
    return { error: "Enter a valid email address and your password.", email: typedEmail };
  }
  const { email, password, next } = parsed.data;

  const h = await headers();
  const ip = (h.get("x-forwarded-for") ?? "").split(",")[0]?.trim() || "unknown";

  try {
    const [ipOk, emailOk] = await Promise.all([
      allowRequest(`login:ip:${ip}`, RATE_LIMITS.loginPerIp),
      allowRequest(`login:email:${email}`, RATE_LIMITS.loginPerEmail),
    ]);
    if (!ipOk || !emailOk) {
      return {
        error: "Too many sign-in attempts. Please wait 15 minutes and try again.",
        email,
      };
    }
  } catch (err) {
    const reported = await reportError(err, { area: "auth.rate_limit", path: "/login" });
    return {
      error: "Sign-in is temporarily unavailable. Nothing was changed. Please try again shortly.",
      reference: reported.reference,
      unrecorded: !reported.recordSaved,
      email,
    };
  }

  const supabase = await createUserClient();
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });

  if (error || !data.user) {
    // Same message whether the email exists or not.
    const isNetwork = error && (error.status === undefined || error.status >= 500);
    if (isNetwork) {
      const reported = await reportError(error, { area: "auth.sign_in", path: "/login" });
      return {
        error: "Sign-in is temporarily unavailable. Please try again shortly.",
        reference: reported.reference,
      unrecorded: !reported.recordSaved,
        email,
      };
    }
    return { error: "Email or password is incorrect.", email };
  }

  // Disabled accounts cannot sign in even with the right password.
  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("id, is_active")
    .eq("id", data.user.id)
    .maybeSingle();

  if (profileError) {
    await supabase.auth.signOut();
    const reported = await reportError(profileError, {
      area: "auth.profile_lookup",
      userId: data.user.id,
      path: "/login",
    });
    return {
      error: "Sign-in could not be completed. Please try again shortly.",
      reference: reported.reference,
      unrecorded: !reported.recordSaved,
      email,
    };
  }
  if (!profile || !profile.is_active) {
    await supabase.auth.signOut();
    return { error: "This account is disabled. Contact your administrator.", email };
  }

  // Best effort: a failed sign-in log entry does not lock the user out,
  // but it is recorded as an error so it can be investigated.
  const { error: logError } = await supabase.rpc("log_event", {
    p_event_type: "auth.signed_in",
    p_summary: "Signed in",
    p_details: {},
  });
  if (logError) {
    await reportError(logError, { area: "auth.log_sign_in", userId: data.user.id, path: "/login" });
  }

  redirect(safeNextPath(next));
}
