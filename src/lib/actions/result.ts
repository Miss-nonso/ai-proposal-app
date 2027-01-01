import "server-only";
import { lookupCurrentUser } from "@/lib/auth";
import { reportError } from "@/lib/errors";

export type ActionOutcome = { ok: boolean; message: string; reference?: string; stale?: boolean };

type SignedIn = Extract<Awaited<ReturnType<typeof lookupCurrentUser>>, { status: "ok" }>;

/** The signed-in, active user, or a ready-made refusal. */
export async function signedIn(area: string): Promise<{ ok: true; c: SignedIn } | { ok: false; r: ActionOutcome }> {
  try {
    const c = await lookupCurrentUser();
    if (c.status === "ok") return { ok: true, c };
    return { ok: false, r: { ok: false, message: c.status === "disabled" ? "Your account is disabled. Contact your administrator." : "You are signed out. Sign in again, then retry." } };
  } catch (err) {
    const rep = await reportError(err, { area });
    return { ok: false, r: { ok: false, message: "The service is unavailable. Nothing changed; try again shortly.", reference: rep.reference } };
  }
}

/** Database refusals with a message meant for the user; anything else is reported. */
export async function rpcFailure(
  error: { code?: string; message: string },
  area: string,
  userId: string,
  details: Record<string, unknown>,
): Promise<ActionOutcome> {
  if (error.code === "PX409") return { ok: false, stale: true, message: error.message };
  if (error.code === "22023") return { ok: false, message: error.message };
  if (error.code === "42501") {
    return { ok: false, message: /^Only /.test(error.message) ? error.message : "You can’t do this (your access may have changed)." };
  }
  const rep = await reportError(error, { area, userId, details });
  return { ok: false, message: `${rep.message} Nothing changed; you can try again.`, reference: rep.reference };
}
