/**
 * Case studies: admin-approved examples of past work. Only cleared, active
 * ones can be chosen for a proposal (at most 3). The full text is printed by
 * code, word for word, and frozen into each version at submission; the AI
 * sees only the title and summary (with amounts and emails removed).
 */
import { z } from "zod";

export const MAX_CASE_STUDIES = 3;

export type CaseStudy = {
  id: string;
  title: string;
  client_label: string;
  summary: string;
  body: string;
  cleared: boolean;
  archived_at: string | null;
  revision: number;
  updated_at: string;
};

/** What a proposal uses: loaded fresh while drafting, frozen at submission. */
export type ChosenCaseStudy = Pick<CaseStudy, "id" | "revision" | "title" | "client_label" | "summary" | "body">;

/** What the PDF prints. */
export type PrintedCaseStudy = { title: string; clientLabel: string; body: string };

const text = (min: number, max: number, what: string) =>
  z
    .string()
    .trim()
    .min(min, min === 1 ? `Enter the ${what}` : `At least ${min} characters`)
    .max(max, `At most ${max.toLocaleString("en-US")} characters`);

export const caseStudySchema = z.object({
  title: text(1, 150, "title"),
  client_label: z.string().trim().max(150, "At most 150 characters"),
  summary: text(1, 600, "summary"),
  body: text(1, 4000, "text"),
  cleared: z.boolean(),
});
export type CaseStudyInput = z.infer<typeof caseStudySchema>;

export function toPrinted(cs: Pick<ChosenCaseStudy, "title" | "client_label" | "body">): PrintedCaseStudy {
  return { title: cs.title, clientLabel: cs.client_label, body: cs.body };
}

/** Orders loaded rows as chosen, and reports chosen ids that are no longer available. */
export function orderChosen<T extends { id: string }>(ids: string[], rows: T[]): { chosen: T[]; unavailable: number } {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const chosen = ids.map((id) => byId.get(id)).filter((r): r is T => !!r);
  return { chosen, unavailable: ids.length - chosen.length };
}
