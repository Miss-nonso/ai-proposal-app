/**
 * Errors raised on purpose by the admin failure switch. The database raises
 * "Simulated failure: <what> (failure switch is on)"; the app turns that into
 * a plain message. The action itself already failed and changed nothing.
 */
const MESSAGES: Array<[RegExp, string]> = [
  [/AI generation/i, "AI generation failed because the failure switch is on (testing). Nothing was saved or charged."],
  [/PDF creation/i, "The PDF could not be created because the failure switch is on (testing). Nothing was submitted or changed."],
  [/approval saving/i, "The decision could not be saved because the failure switch is on (testing). Nothing changed."],
  [/event logging/i, "This action could not be written to the log because the failure switch is on (testing), so it was not carried out. Nothing changed."],
];

function messageOf(err: unknown): string {
  return err && typeof err === "object" && "message" in err ? String((err as { message: unknown }).message) : "";
}

export function isSimulatedFailure(err: unknown): boolean {
  return /^Simulated failure:/.test(messageOf(err)) || (err as { code?: unknown } | null)?.code === "PX503";
}

/** The message to show for a simulated failure, or null for a real error. */
export function simulatedFailureMessage(err: unknown): string | null {
  if (!isSimulatedFailure(err)) return null;
  const raw = messageOf(err);
  const found = MESSAGES.find(([re]) => re.test(raw));
  return `${found ? found[1] : "This action failed because the failure switch is on (testing). Nothing changed."} Try again once it’s off.`;
}
