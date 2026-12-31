import "server-only";
import { io } from "next/cache";
import { notFound, redirect } from "next/navigation";
import { createUserClient } from "@/lib/supabase/server";
import { isAuthOutage } from "./outage";

export type Role = "salesperson" | "manager" | "admin";

export type CurrentUser = {
  id: string;
  email: string;
  fullName: string;
  jobTitle: string | null;
  roles: Role[];
};

export function hasRole(user: Pick<CurrentUser, "roles">, role: Role): boolean {
  // Admin can do everything a manager or salesperson can.
  return user.roles.includes(role) || user.roles.includes("admin");
}

type UserClient = Awaited<ReturnType<typeof createUserClient>>;

type Lookup =
  | { status: "ok"; user: CurrentUser; supabase: UserClient }
  | { status: "signed_out" }
  | { status: "disabled" }
  /** Invited account that hasn't replaced its temporary password yet: it has no access until it does. */
  | { status: "password_change_required"; user: CurrentUser; supabase: UserClient; expired: boolean };

/**
 * Looks up the signed-in user on every call — deliberately not cached — so a
 * disabled account or removed role takes effect on the very next request.
 * getUser() asks Supabase Auth to confirm the session (catches deleted or
 * banned users); the profile query goes through row-level security.
 */
export async function lookupCurrentUser(): Promise<Lookup> {
  // Request-time only: the session check reads the clock, which must never be
  // captured in a prerendered shell (Next.js instant-navigation validation).
  await io();
  const supabase = await createUserClient();
  const { data: authData, error: authError } = await supabase.auth.getUser();
  // Auth unreachable is an error ("try again"), not a sign-out.
  if (isAuthOutage(authError)) throw authError;
  if (authError || !authData.user) return { status: "signed_out" };

  const { data: profile, error } = await supabase
    .from("profiles")
    .select("id, email, full_name, job_title, roles, is_active, must_change_password, temp_password_expires_at")
    .eq("id", authData.user.id)
    .maybeSingle();

  if (error) throw error;
  // RLS hides inactive profiles from their owner, so "no row" means disabled
  // (or a missing profile, which is treated the same way).
  if (!profile || !profile.is_active) return { status: "disabled" };

  const user: CurrentUser = {
    id: profile.id,
    email: profile.email,
    fullName: profile.full_name,
    jobTitle: profile.job_title,
    roles: profile.roles as Role[],
  };
  if (profile.must_change_password) {
    const exp = profile.temp_password_expires_at ? Date.parse(profile.temp_password_expires_at) : NaN;
    return { status: "password_change_required", supabase, user, expired: Number.isFinite(exp) && exp < Date.now() };
  }
  return { status: "ok", supabase, user };
}

/**
 * Light check for frequent actions (autosave): verifies the session token
 * (locally when the project uses asymmetric signing keys) without loading the
 * profile. Only use it where the database function called next checks the
 * caller's role, ownership and active status itself — save_intake does.
 */
export async function lookupSession(): Promise<{ userId: string; supabase: UserClient } | null> {
  await io();
  const supabase = await createUserClient();
  const { data, error } = await supabase.auth.getClaims();
  if (isAuthOutage(error)) throw error; // callers report "service unavailable" and retry
  const sub = data?.claims?.sub;
  if (error || typeof sub !== "string") return null;
  return { userId: sub, supabase };
}

/** For pages: returns the user or redirects to the login page. */
export async function requireUser(): Promise<CurrentUser> {
  const result = await lookupCurrentUser();
  if (result.status === "ok") return result.user;
  // Sign the disabled user out (clears their cookies), then show the reason.
  if (result.status === "disabled") redirect("/auth/signout?reason=disabled");
  if (result.status === "password_change_required") redirect("/account/password");
  redirect("/login");
}

/** For pages that query as the user: the user plus their verified client. */
export async function requireUserWithClient(): Promise<{ user: CurrentUser; supabase: UserClient }> {
  const result = await lookupCurrentUser();
  if (result.status === "ok") return { user: result.user, supabase: result.supabase };
  if (result.status === "disabled") redirect("/auth/signout?reason=disabled");
  if (result.status === "password_change_required") redirect("/account/password");
  redirect("/login");
}

/** For pages: returns the user if they hold the role, otherwise shows 404. */
export async function requireRole(role: Role): Promise<CurrentUser> {
  const user = await requireUser();
  if (!hasRole(user, role)) notFound();
  return user;
}
