"use server";

import { z } from "zod";
import { rpcFailure, signedIn, type ActionOutcome } from "@/lib/actions/result";
import { outcomeProblem, OUTCOME_LABELS, type Outcome } from "@/lib/proposals/outcome";

/** Records or changes the sales outcome of a sent proposal (owner or manager; logged). */
export async function setOutcome(input: unknown): Promise<ActionOutcome> {
  const parsed = z
    .object({ proposalId: z.uuid(), outcome: z.string().max(20), reason: z.string().max(40), note: z.string().max(1000) })
    .safeParse(input);
  if (!parsed.success) return { ok: false, message: "The note is too long: keep it under 1,000 characters, then save again." };
  const d = parsed.data;
  const problem = outcomeProblem(d);
  if (problem) return { ok: false, message: problem };
  const s = await signedIn("proposal.outcome.auth");
  if (!s.ok) return s.r;
  const { error } = await s.c.supabase.rpc("set_outcome", {
    p_proposal_id: d.proposalId,
    p_outcome: d.outcome,
    p_reason: d.outcome === "won" ? null : d.reason,
    p_note: d.note,
  });
  if (error) return rpcFailure(error, "proposal.outcome", s.c.user.id, { proposalId: d.proposalId });
  return {
    ok: true,
    message: `Saved: ${OUTCOME_LABELS[d.outcome as Outcome]}.${d.outcome === "no_response" ? "" : " Any follow-up date was cleared."}`,
  };
}

/** Sets or clears the follow-up date of a sent proposal (owner or manager; logged). */
export async function setFollowUp(input: unknown): Promise<ActionOutcome> {
  const parsed = z
    .object({ proposalId: z.uuid(), date: z.union([z.iso.date(), z.literal("")]) })
    .safeParse(input);
  if (!parsed.success) return { ok: false, message: "Enter a valid date." };
  const d = parsed.data;
  const s = await signedIn("proposal.follow_up.auth");
  if (!s.ok) return s.r;
  const { error } = await s.c.supabase.rpc("set_follow_up", { p_proposal_id: d.proposalId, p_date: d.date || null });
  if (error) return rpcFailure(error, "proposal.follow_up", s.c.user.id, { proposalId: d.proposalId });
  return { ok: true, message: d.date ? "Follow-up date saved. The owner gets a reminder at 09:00 that day." : "Follow-up date cleared." };
}

/** A manager moves one proposal to another active salesperson (logged; frozen versions untouched). */
export async function reassignProposal(input: unknown): Promise<ActionOutcome> {
  const parsed = z.object({ proposalId: z.uuid(), to: z.uuid(), note: z.string().max(500) }).safeParse(input);
  if (!parsed.success) return { ok: false, message: "Choose a salesperson (the note is at most 500 characters)." };
  const d = parsed.data;
  const s = await signedIn("proposal.reassign.auth");
  if (!s.ok) return s.r;
  const { error } = await s.c.supabase.rpc("reassign_proposal", { p_proposal_id: d.proposalId, p_to: d.to, p_note: d.note });
  if (error) return rpcFailure(error, "proposal.reassign", s.c.user.id, { proposalId: d.proposalId });
  // No alert is created when managers reassign to themselves.
  return { ok: true, message: d.to === s.c.user.id ? "Reassigned to you." : "Reassigned. The new owner was alerted." };
}

/** A manager moves all of one person's proposals to another active salesperson. */
export async function reassignAll(input: unknown): Promise<ActionOutcome> {
  const parsed = z.object({ from: z.uuid(), to: z.uuid(), note: z.string().max(500) }).safeParse(input);
  if (!parsed.success) return { ok: false, message: "Choose both people (the note is at most 500 characters)." };
  const d = parsed.data;
  const s = await signedIn("proposals.reassign_all.auth");
  if (!s.ok) return s.r;
  const { data, error } = await s.c.supabase.rpc("reassign_all_proposals", { p_from: d.from, p_to: d.to, p_note: d.note });
  if (error) return rpcFailure(error, "proposals.reassign_all", s.c.user.id, { from: d.from, to: d.to });
  const r = (data ?? {}) as { moved?: number; skipped?: number };
  const moved = r.moved ?? 0;
  const skipped = r.skipped ?? 0;
  return {
    ok: true,
    message:
      `${moved} proposal${moved === 1 ? "" : "s"} reassigned.${d.to === s.c.user.id ? "" : " The new owner was alerted."}` +
      (skipped ? ` ${skipped} skipped because a send is in progress or unconfirmed; resolve ${skipped === 1 ? "it" : "them"}, then reassign.` : ""),
  };
}
