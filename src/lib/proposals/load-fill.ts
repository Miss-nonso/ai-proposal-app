import "server-only";
import type { FillSuggestion } from "@/lib/fill/suggestions";

type UserClient = Awaited<ReturnType<typeof import("@/lib/supabase/server").createUserClient>>;

export type FillDecision = { decision: "accepted" | "dismissed"; option: number | null };

export type FillView = {
  id: string;
  createdAt: string;
  intakeRevision: number;
  suggestions: FillSuggestion[];
  notes: string[];
  decisions: Record<string, FillDecision>;
};

/** The newest set of suggestions from files, with what the salesperson did about each (through RLS). */
export async function loadFillState(supabase: UserClient, proposalId: string): Promise<FillView | null> {
  const { data, error } = await supabase
    .from("intake_fill_runs")
    .select("id, created_at, intake_revision, suggestions, notes, intake_fill_decisions (suggestion_id, decision, option_index)")
    .eq("proposal_id", proposalId)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const decisions: Record<string, FillDecision> = {};
  for (const d of (data.intake_fill_decisions ?? []) as { suggestion_id: string; decision: FillDecision["decision"]; option_index: number | null }[]) {
    decisions[d.suggestion_id] = { decision: d.decision, option: d.option_index };
  }
  return {
    id: data.id as string,
    createdAt: data.created_at as string,
    intakeRevision: data.intake_revision as number,
    suggestions: (data.suggestions ?? []) as FillSuggestion[],
    notes: (data.notes ?? []) as string[],
    decisions,
  };
}
