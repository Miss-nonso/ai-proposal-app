import "server-only";
import { createServiceClient } from "@/lib/supabase/admin";
import { newErrorReference } from "./reference";
import { simulatedFailureMessage } from "./simulated";

export { isSimulatedFailure, simulatedFailureMessage } from "./simulated";

/**
 * An error whose message is safe to show the user. Anything else is shown
 * as a generic message plus a reference ID.
 */
export class UserFacingError extends Error {
  constructor(
    message: string,
    readonly code: string = "user_error",
  ) {
    super(message);
    this.name = "UserFacingError";
  }
}

export type ReportedError = {
  reference: string;
  /** Message safe to show the user. */
  message: string;
  /** True when the error record itself could not be saved (shown to the user too). */
  recordSaved: boolean;
};

type ReportContext = {
  area: string;
  userId?: string | null;
  path?: string | null;
  details?: Record<string, unknown>;
};

function describe(err: unknown): { message: string; details: Record<string, unknown> } {
  if (err instanceof Error) {
    const anyErr = err as Error & { code?: unknown; details?: unknown; hint?: unknown };
    return {
      message: err.message.slice(0, 2000),
      details: {
        name: err.name,
        code: anyErr.code ?? null,
        pgDetails: typeof anyErr.details === "string" ? anyErr.details : null,
        hint: typeof anyErr.hint === "string" ? anyErr.hint : null,
        stack: err.stack?.split("\n").slice(0, 8).join("\n") ?? null,
      },
    };
  }
  if (err && typeof err === "object" && "message" in err) {
    return { message: String((err as { message: unknown }).message).slice(0, 2000), details: { raw: err } };
  }
  return { message: String(err).slice(0, 2000), details: {} };
}

/**
 * Records an error with a reference ID and returns what to show the user.
 * Never throws: if the error table is unreachable, the reference still goes
 * to the server log so it can be found.
 */
export async function reportError(err: unknown, ctx: ReportContext): Promise<ReportedError> {
  const reference = newErrorReference();
  const { message, details } = describe(err);
  const userMessage =
    err instanceof UserFacingError
      ? err.message
      : (simulatedFailureMessage(err) ?? "Something went wrong and the action was not completed.");

  let recordSaved = false;
  try {
    const supabase = createServiceClient();
    const { error } = await supabase.from("errors").insert({
      reference,
      area: ctx.area.slice(0, 80),
      user_id: ctx.userId ?? null,
      message,
      details: { ...details, ...ctx.details },
      request_path: ctx.path?.slice(0, 500) ?? null,
    });
    recordSaved = !error;
    if (error) console.error(`[${reference}] could not save error record:`, error.message);
  } catch (saveErr) {
    console.error(`[${reference}] could not save error record:`, describe(saveErr).message);
  }

  // Server log line (Vercel logs) — always written, never includes secrets.
  console.error(`[${reference}] ${ctx.area}: ${message}`);

  return { reference, message: userMessage, recordSaved };
}
