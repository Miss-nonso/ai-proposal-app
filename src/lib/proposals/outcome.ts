/**
 * Sales outcomes and follow-up dates (Checkpoint 3.2, DECISIONS rows 30–33).
 * Pure helpers shared by the forms, the register and the tests. The database
 * functions set_outcome and set_follow_up apply the same rules and are the authority.
 */

export const OUTCOMES = ["won", "lost", "no_response"] as const;
export type Outcome = (typeof OUTCOMES)[number];

export const OUTCOME_LABELS: Record<Outcome, string> = {
  won: "Won",
  lost: "Lost",
  no_response: "No response",
};

export const LOST_REASONS = [
  { value: "price", label: "Price" },
  { value: "timing", label: "Timing" },
  { value: "other_supplier", label: "Chose another supplier" },
  { value: "no_budget", label: "No budget" },
  { value: "scope_changed", label: "Scope changed" },
  { value: "other", label: "Other (say in the note)" },
] as const;

export const NO_RESPONSE_REASONS = [
  { value: "went_quiet", label: "Went quiet" },
  { value: "contact_left", label: "Contact left" },
  { value: "other", label: "Other (say in the note)" },
] as const;

const REASON_LABELS: Record<string, string> = {
  price: "price",
  timing: "timing",
  other_supplier: "chose another supplier",
  no_budget: "no budget",
  scope_changed: "scope changed",
  went_quiet: "went quiet",
  contact_left: "contact left",
  other: "other",
};

/** Statuses that count as "sent" for outcomes and follow-ups. */
export const SENT_STATUSES = ["accepted_by_provider", "delivered"] as const;

export function isOutcome(v: unknown): v is Outcome {
  return typeof v === "string" && (OUTCOMES as readonly string[]).includes(v);
}

export function reasonsFor(outcome: Outcome | ""): ReadonlyArray<{ value: string; label: string }> {
  if (outcome === "lost") return LOST_REASONS;
  if (outcome === "no_response") return NO_RESPONSE_REASONS;
  return [];
}

/** "Won", "Lost (price)", "No response (went quiet)". */
export function outcomeText(outcome: string | null, reason: string | null): string {
  if (!isOutcome(outcome)) return "";
  const label = OUTCOME_LABELS[outcome];
  return reason ? `${label} (${REASON_LABELS[reason] ?? reason})` : label;
}

/** The first problem with an outcome as entered, or null. Mirrors set_outcome. */
export function outcomeProblem(input: { outcome: string; reason: string; note: string }): string | null {
  if (!isOutcome(input.outcome)) return "Choose Won, Lost or No response.";
  const reasons = reasonsFor(input.outcome);
  if (reasons.length && !reasons.some((r) => r.value === input.reason)) {
    return input.outcome === "lost" ? "Choose why it was lost." : "Choose why there was no response.";
  }
  const note = input.note.trim();
  if (note.length > 1000) return "The note is too long (1,000 characters at most).";
  if (input.outcome !== "won" && input.reason === "other" && note.length < 3) return "Say what the other reason was in the note.";
  return null;
}

/** Adds whole days to a YYYY-MM-DD date. */
export function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The first problem with a follow-up date (YYYY-MM-DD, business time zone), or null. Mirrors set_follow_up. */
export function followUpProblem(date: string, today: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) return "Enter a date.";
  if (date < today || date > addDays(today, 365)) return "Choose a date from today to a year ahead.";
  return null;
}

/** Whether a follow-up is due today or overdue (only while there is no final outcome). */
export function followUpDue(row: { status: string; outcome: string | null; followUpOn: string | null }, today: string): boolean {
  return (
    !!row.followUpOn &&
    (SENT_STATUSES as readonly string[]).includes(row.status) &&
    (row.outcome === null || row.outcome === "no_response") &&
    row.followUpOn <= today
  );
}
