import { NextResponse, type NextRequest } from "next/server";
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
    const { error: logError } = await supabase.rpc("log_event", {
      p_event_type: "auth.signed_out",
      p_summary: safeReason === "disabled" ? "Signed out (account disabled)" : "Signed out",
      p_details: {},
    });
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

/** Used when the server finds a disabled account mid-session. */
export async function GET(request: NextRequest) {
  const reason = request.nextUrl.searchParams.get("reason") ?? "signed_out";
  return signOutAndRedirect(request, reason);
}
