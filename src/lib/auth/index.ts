import "server-only";
import { notFound, redirect } from "next/navigation";
import { createUserClient } from "@/lib/supabase/server";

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
  | { status: "disabled" };

/**
 * Looks up the signed-in user on every call — deliberately not cached — so a
 * disabled account or removed role takes effect on the very next request.
 * getUser() asks Supabase Auth to confirm the session (catches deleted or
 * banned users); the profile query goes through row-level security.
 */
export async function lookupCurrentUser(): Promise<Lookup> {
  const supabase = await createUserClient();
  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError || !authData.user) return { status: "signed_out" };

  const { data: profile, error } = await supabase
    .from("profiles")
    .select("id, email, full_name, job_title, roles, is_active")
    .eq("id", authData.user.id)
    .maybeSingle();

  if (error) throw error;
  // RLS hides inactive profiles from their owner, so "no row" means disabled
  // (or a missing profile, which is treated the same way).
  if (!profile || !profile.is_active) return { status: "disabled" };

  return {
    status: "ok",
    supabase,
    user: {
      id: profile.id,
      email: profile.email,
      fullName: profile.full_name,
      jobTitle: profile.job_title,
      roles: profile.roles as Role[],
    },
  };
}

/** For pages: returns the user or redirects to the login page. */
export async function requireUser(): Promise<CurrentUser> {
  const result = await lookupCurrentUser();
  if (result.status === "ok") return result.user;
  // Sign the disabled user out (clears their cookies), then show the reason.
  if (result.status === "disabled") redirect("/auth/signout?reason=disabled");
  redirect("/login");
}

/** For pages: returns the user if they hold the role, otherwise shows 404. */
export async function requireRole(role: Role): Promise<CurrentUser> {
  const user = await requireUser();
  if (!hasRole(user, role)) notFound();
  return user;
}
