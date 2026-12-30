"use server";

import { z } from "zod";
import { runAnalysis, runDraft, type AiActionResult } from "@/lib/ai/run";
import { lookupSession } from "@/lib/auth";
import { reportError } from "@/lib/errors";

const runInput = z.object({ proposalId: z.uuid(), expectedRevision: z.number().int().min(1) });

const SIGNED_OUT: AiActionResult = { ok: false, message: "You are signed out. Sign in again, then retry." };

async function session(area: string) {
  try {
    return await lookupSession();
  } catch (err) {
    await reportError(err, { area });
    return undefined;
  }
}

/** Checks the intake: code checks always, plus one Claude call when there is enough to review. */
export async function analyseIntake(input: unknown): Promise<AiActionResult> {
  const parsed = runInput.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Invalid request." };
  const s = await session("ai.analysis.auth");
  if (s === undefined) return { ok: false, message: "The service is unavailable. Try again shortly." };
  if (!s) return SIGNED_OUT;
  return runAnalysis(s.supabase, s.userId, parsed.data.proposalId, parsed.data.expectedRevision);
}

/** Writes a new draft. The previous draft is kept. */
export async function generateDraft(input: unknown): Promise<AiActionResult> {
  const parsed = runInput.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Invalid request." };
  const s = await session("ai.draft.auth");
  if (s === undefined) return { ok: false, message: "The service is unavailable. Try again shortly." };
  if (!s) return SIGNED_OUT;
  return runDraft(s.supabase, s.userId, parsed.data.proposalId, parsed.data.expectedRevision);
}

const decideInput = z.object({
  analysisId: z.uuid(),
  findingId: z.string().regex(/^[A-Z][0-9]{1,3}$/),
  decision: z.enum(["fixed", "accept_gap", "accept", "proceed", "adjust", "use_notes", "use_file", "noted"]),
  note: z.string().max(1000).default(""),
});

/** Records the salesperson's decision on one finding (logged in the database). */
export async function decideFinding(input: unknown): Promise<AiActionResult> {
  const parsed = decideInput.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Invalid request." };
  const s = await session("ai.decision.auth");
  if (s === undefined) return { ok: false, message: "The service is unavailable. Try again shortly." };
  if (!s) return SIGNED_OUT;
  const { analysisId, findingId, decision, note } = parsed.data;
  const { data, error } = await s.supabase.rpc("decide_finding", {
    p_analysis_id: analysisId,
    p_finding_id: findingId,
    p_decision: decision,
    p_note: note,
  });
  if (error) {
    if (error.code === "PX409" || error.code === "22023") return { ok: false, message: error.message };
    if (error.code === "42501") return { ok: false, message: "You can’t change this proposal now." };
    const reported = await reportError(error, { area: "ai.decision", userId: s.userId });
    return { ok: false, message: reported.message, reference: reported.reference };
  }
  return { ok: true, message: data === "draft" ? "Saved. No blocking items left." : "Saved." };
}
