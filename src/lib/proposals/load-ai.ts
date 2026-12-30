import "server-only";
import { SECTION_TITLES, type StoredFinding, type StoredSection } from "@/lib/ai/schemas";

type UserClient = Awaited<ReturnType<typeof import("@/lib/supabase/server").createUserClient>>;

export type AiUsage = {
  spent_micro_usd: number;
  cap_micro_usd: number;
  drafts_used: number;
  drafts_limit: number;
  analyses_used: number;
  analyses_limit: number;
  sections_used: number;
  sections_limit: number;
  unresolved_blocking: number;
};

/** A draft section as the workspace shows it. */
export type WorkspaceSection = StoredSection & {
  origin: "ai" | "edited";
  revision: number;
  basis: Record<string, string>;
  updatedAt: string;
  candidate: {
    blocks: StoredSection["blocks"];
    sources: StoredSection["sources"];
    flags: StoredSection["flags"];
    instruction: string;
    created_at: string;
  } | null;
};

export type AiAnalysisView = {
  id: string;
  createdAt: string;
  intakeRevision: number;
  summary: string;
  usedAi: boolean;
  findings: StoredFinding[];
  decisions: Record<string, { decision: string; note: string }>;
};

export type AiDraftView = {
  id: string;
  number: number;
  createdAt: string;
  intakeRevision: number;
  model: string;
  costMicroUsd: number;
  durationMs: number;
  blockedFlags: number;
  reviewFlags: number;
  notes: string[];
  sections: WorkspaceSection[];
};

export type AiState = {
  usage: AiUsage;
  analysis: AiAnalysisView | null;
  draft: AiDraftView | null;
  draftCount: number;
};

/** Everything the AI panel shows, read through row-level security. */
export async function loadAiState(supabase: UserClient, proposalId: string): Promise<AiState> {
  const [usageRes, analysisRes, draftRes, countRes] = await Promise.all([
    supabase.rpc("ai_usage", { p_proposal_id: proposalId }),
    supabase
      .from("intake_analyses")
      .select("id, created_at, intake_revision, summary, run_id, findings, analysis_decisions (finding_id, decision, note)")
      .eq("proposal_id", proposalId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    supabase
      .from("drafts")
      .select(
        "id, number, created_at, intake_revision, blocked_flags, review_flags, notes, ai_runs (model, served_model, cost_micro_usd, duration_ms), draft_sections (key, position, title, blocks, sources, flags, origin, revision, basis, candidate, updated_at)",
      )
      .eq("proposal_id", proposalId)
      .order("number", { ascending: false })
      .limit(1)
      .maybeSingle(),
    supabase.from("drafts").select("id", { count: "exact", head: true }).eq("proposal_id", proposalId),
  ]);
  for (const r of [usageRes, analysisRes, draftRes, countRes]) if (r.error) throw r.error;

  const a = analysisRes.data;
  const analysis: AiAnalysisView | null = a
    ? {
        id: a.id,
        createdAt: a.created_at,
        intakeRevision: a.intake_revision,
        summary: a.summary,
        usedAi: a.run_id !== null,
        findings: a.findings as StoredFinding[],
        decisions: Object.fromEntries(
          (a.analysis_decisions ?? []).map((d: { finding_id: string; decision: string; note: string }) => [d.finding_id, { decision: d.decision, note: d.note }]),
        ),
      }
    : null;

  const d = draftRes.data;
  const run = (Array.isArray(d?.ai_runs) ? d?.ai_runs[0] : d?.ai_runs) as
    | { model: string; served_model: string | null; cost_micro_usd: number | null; duration_ms: number | null }
    | null
    | undefined;
  const draft: AiDraftView | null = d
    ? {
        id: d.id,
        number: d.number,
        createdAt: d.created_at,
        intakeRevision: d.intake_revision,
        model: run?.served_model ?? run?.model ?? "",
        costMicroUsd: Number(run?.cost_micro_usd ?? 0),
        durationMs: run?.duration_ms ?? 0,
        blockedFlags: d.blocked_flags,
        reviewFlags: d.review_flags,
        notes: (d.notes as string[]) ?? [],
        sections: [...((d.draft_sections ?? []) as (Omit<WorkspaceSection, "updatedAt"> & { position: number; updated_at: string })[])]
          .sort((x, y) => x.position - y.position)
          .map((row) => {
            const { updated_at, ...rest } = row;
            return { ...rest, title: SECTION_TITLES[rest.key] ?? rest.title, updatedAt: updated_at };
          }),
      }
    : null;

  return { usage: usageRes.data as AiUsage, analysis, draft, draftCount: countRes.count ?? 0 };
}
