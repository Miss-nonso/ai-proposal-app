/**
 * Public Supabase settings. These are safe in the browser: the anon key only
 * grants what row-level security allows for the signed-in user.
 * Referenced as literal process.env.NEXT_PUBLIC_* so Next.js inlines them.
 */
export function publicSupabaseEnv() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) {
    throw new Error(
      "Supabase is not configured: NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY are required",
    );
  }
  return { url, anonKey };
}
