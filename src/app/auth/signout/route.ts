import { NextResponse, type NextRequest } from "next/server";
import { lookupCurrentUser } from "@/lib/auth";
import { reportError } from "@/lib/errors";
import { createUserClient } from "@/lib/supabase/server";

const ALLOWED_REASONS = new Set(["disabled", "signed_out"]);

async function signOutAndRedirect(request: NextRequest, reason: string) {
  const safeReason = ALLOWED_REASONS.has(reason) ? reason : "signed_out";
  const supabase = await createUserClient();
  const timings: Record<string, number> = {};
  let t = Date.now();

  // Load the session explicitly so the log entry is written as this user.
  const { data: userData } = await supabase.auth.getUser();
  timings.getUser = Date.now() - t;
  const userId = userData.user?.id ?? null;

  if (userId) {
    t = Date.now();
    const { error: logError } = await supabase.rpc("log_auth_event", { p_kind: "signed_out" });
    timings.logEvent = Date.now() - t;
    // A disabled account cannot write to the log (by design); that is expected.
    if (logError && safeReason !== "disabled") {
      await reportError(logError, { area: "auth.log_sign_out", userId, path: "/auth/signout" });
    }
  }

  t = Date.now();
  // "local" clears this browser's session without a round trip that revokes
  // every session for the user.
  const { error: signOutError } = await supabase.auth.signOut({ scope: "local" });
  timings.signOut = Date.now() - t;
  if (signOutError) {
    await reportError(signOutError, { area: "auth.sign_out", userId, path: "/auth/signout" });
  }

  const total = Object.values(timings).reduce((a, b) => a + b, 0);
  if (total > 3000) {
    console.warn(`[auth.signout] slow sign-out ${total}ms`, timings);
  }

  const url = request.nextUrl.clone();
  url.pathname = "/login";
  url.search = "";
  url.searchParams.set("reason", safeReason);
  return NextResponse.redirect(url, { status: 303 });
}

/** Normal sign-out from the header form. */
export async function POST(request: NextRequest) {
  return signOutAndRedirect(request, "signed_out");
}

/**
 * Used when the server finds a disabled account mid-session. A link from
 * another site can't sign an active user out: GET only works for an account
 * that really is disabled (or already signed out).
 */
export async function GET(request: NextRequest) {
  const current = await lookupCurrentUser();
  if (current.status === "ok" || current.status === "password_change_required") {
    const home = request.nextUrl.clone();
    home.pathname = current.status === "ok" ? "/" : "/account/password";
    home.search = "";
    return NextResponse.redirect(home, { status: 303 });
  }
  return signOutAndRedirect(request, current.status === "disabled" ? "disabled" : "signed_out");
}
