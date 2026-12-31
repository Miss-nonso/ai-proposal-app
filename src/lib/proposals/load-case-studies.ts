import "server-only";
import type { UserClient } from "@/lib/ai/run";

export type CaseStudyOption = { id: string; title: string; client_label: string; summary: string };
export type CaseStudyChoice = {
  /** Chosen for this proposal, in order (may include retired ones until removed). */
  chosenIds: string[];
  /** Cleared, active case studies anyone signed in may choose. */
  options: CaseStudyOption[];
};

/** The proposal's chosen case studies and the ones that can be chosen (row-level security applies). */
export async function loadCaseStudyChoice(supabase: UserClient, proposalId: string): Promise<CaseStudyChoice> {
  const [intakeRes, optionsRes] = await Promise.all([
    supabase.from("proposal_intakes").select("case_study_ids").eq("proposal_id", proposalId).maybeSingle(),
    supabase
      .from("case_studies")
      .select("id, title, client_label, summary")
      .eq("cleared", true)
      .is("archived_at", null)
      .order("title"),
  ]);
  if (intakeRes.error) throw intakeRes.error;
  if (optionsRes.error) throw optionsRes.error;
  return {
    chosenIds: ((intakeRes.data?.case_study_ids ?? []) as string[]).filter(Boolean),
    options: (optionsRes.data ?? []) as CaseStudyOption[],
  };
}
