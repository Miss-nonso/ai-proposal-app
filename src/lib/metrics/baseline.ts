import { z } from "zod";

/** The owner's numbers from before the app (setting 'baseline'). Empty = not measured yet. */
const num = (max: number, label: string) =>
  z.number().min(0, `${label} can’t be negative`).max(max, `${label} must be at most ${max.toLocaleString("en-GB")}`).nullable();

export const baselineSchema = z.object({
  hours_per_proposal: num(10000, "Hours"),
  correction_rounds: num(10000, "Rounds"),
  days_call_to_send: num(10000, "Days"),
  proposals_per_month: num(10000, "Proposals"),
  win_rate_pct: num(100, "Win rate"),
  note: z.string().trim().max(300, "At most 300 characters"),
});
export type Baseline = z.infer<typeof baselineSchema>;

export const EMPTY_BASELINE: Baseline = {
  hours_per_proposal: null,
  correction_rounds: null,
  days_call_to_send: null,
  proposals_per_month: null,
  win_rate_pct: null,
  note: "",
};

/** Reads the stored setting; anything malformed counts as not measured. */
export function readBaseline(value: unknown): Baseline {
  const r = baselineSchema.safeParse({ ...EMPTY_BASELINE, ...(value && typeof value === "object" ? value : {}) });
  return r.success ? r.data : EMPTY_BASELINE;
}
