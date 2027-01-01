import { z } from "zod";

/** Reasons a client can give when declining on the proposal link (same values as a Lost outcome). */
export const DECLINE_REASONS = [
  { value: "price", label: "Price" },
  { value: "timing", label: "Timing" },
  { value: "other_supplier", label: "We chose another supplier" },
  { value: "no_budget", label: "No budget" },
  { value: "scope_changed", label: "Our needs changed" },
  { value: "other", label: "Other (please say in the note)" },
] as const;

const REASON_VALUES = DECLINE_REASONS.map((r) => r.value) as [string, ...string[]];

const text = (max: number) => z.string().trim().max(max).catch("");

/**
 * The client's answer as posted by the two forms on the link page. The database checks it again;
 * this only rejects obviously bad input early. Accepting needs a name (2+ characters) and the tick box;
 * declining needs a reason, and "other" needs a note (3+ characters).
 */
export const ClientAnswer = z.discriminatedUnion("decision", [
  z.object({
    decision: z.literal("accepted"),
    name: z.string().trim().min(2).max(120),
    confirm: z.literal("yes"),
  }),
  z
    .object({
      decision: z.literal("declined"),
      reason: z.enum(REASON_VALUES),
      note: text(500),
    })
    .refine((v) => v.reason !== "other" || v.note.length >= 3, { path: ["note"] }),
]);
export type ClientAnswer = z.infer<typeof ClientAnswer>;

export function parseClientAnswer(form: Record<string, unknown>): ClientAnswer | null {
  const r = ClientAnswer.safeParse(form);
  return r.success ? r.data : null;
}

export function declineReasonLabel(value: string | null | undefined): string {
  return DECLINE_REASONS.find((r) => r.value === value)?.label.replace(/ \(please say in the note\)$/, "") ?? "";
}

/** Messages shown on the link page after the form posts back (?answered=…). */
export const ANSWERED_MESSAGES: Record<string, { tone: "ok" | "warn"; text: string }> = {
  recorded: { tone: "ok", text: "Thank you. Your answer has been recorded and the team has been told." },
  already: { tone: "warn", text: "An answer was already given on this link. To change it, please contact us." },
  invalid: { tone: "warn", text: "Please check the form: accepting needs your name and the tick box; declining needs a reason (and a note for “Other”)." },
  busy: { tone: "warn", text: "Too many requests were made just now. Wait a few minutes and try again." },
  closed: { tone: "warn", text: "This link can no longer take an answer. Please contact us." },
  error: { tone: "warn", text: "We couldn’t save your answer. Please try again in a moment, or contact us." },
};
