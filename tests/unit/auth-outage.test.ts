import { AuthApiError, AuthRetryableFetchError, AuthSessionMissingError } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { isAuthOutage } from "@/lib/auth/outage";

describe("auth outage vs signed out", () => {
  it("treats network failures and server errors as an outage (try again), not a sign-out", () => {
    expect(isAuthOutage(new AuthRetryableFetchError("fetch failed", 0))).toBe(true);
    expect(isAuthOutage(new AuthApiError("upstream", 502, "unexpected_failure"))).toBe(true);
    expect(isAuthOutage(new Error("ETIMEDOUT"))).toBe(true);
  });

  it("treats a real 'not signed in' answer as signed out", () => {
    expect(isAuthOutage(null)).toBe(false);
    expect(isAuthOutage(new AuthSessionMissingError())).toBe(false);
    expect(isAuthOutage(new AuthApiError("invalid JWT", 401, "bad_jwt"))).toBe(false);
    expect(isAuthOutage(new AuthApiError("user not found", 403, "user_not_found"))).toBe(false);
  });
});
