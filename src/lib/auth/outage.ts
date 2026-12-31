import { isAuthRetryableFetchError, isAuthSessionMissingError } from "@supabase/supabase-js";

/**
 * True when Supabase Auth could not be reached or failed on its side (network
 * timeout, 5xx), as opposed to answering "this session is not valid". An
 * outage must not be treated as signed out: that sends a signed-in user to the
 * sign-in page and tells them they were signed out, when the truth is "try again".
 */
export function isAuthOutage(error: unknown): boolean {
  if (!error) return false;
  if (isAuthSessionMissingError(error)) return false;
  if (isAuthRetryableFetchError(error)) return true;
  const status = (error as { status?: unknown }).status;
  return typeof status !== "number" || status === 0 || status >= 500;
}
