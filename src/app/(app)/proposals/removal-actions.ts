"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { rpcFailure, signedIn, type ActionOutcome } from "@/lib/actions/result";
import { hasRole } from "@/lib/auth";
import { REMOVAL_DAYS } from "@/lib/proposals/removal";

const reason = z.string().trim().min(3, "Give a reason (at least 3 characters).").max(500, "The reason is at most 500 characters.");

function refresh() {
  revalidatePath("/");
  revalidatePath("/admin/removals");
}

/** Anyone who can see the proposal asks an admin to remove it (logged; admins and the owner are alerted). */
export async function requestRemoval(input: unknown): Promise<ActionOutcome> {
  const parsed = z.object({ proposalId: z.uuid(), reason }).safeParse(input);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Something on this page was out of date or incomplete. Refresh the page and try again." };
  const s = await signedIn("proposal.removal.request.auth");
  if (!s.ok) return s.r;
  const { error } = await s.c.supabase.rpc("request_proposal_removal", { p_proposal_id: parsed.data.proposalId, p_reason: parsed.data.reason });
  if (error) return rpcFailure(error, "proposal.removal.request", s.c.user.id, { proposalId: parsed.data.proposalId });
  refresh();
  return { ok: true, message: "Removal requested. An admin approves or refuses it; you’ll get an alert." };
}

/** The person who asked withdraws their request. */
export async function cancelRemovalRequest(input: unknown): Promise<ActionOutcome> {
  const parsed = z.object({ proposalId: z.uuid() }).safeParse(input);
  if (!parsed.success) return { ok: false, message: "Something on this page was out of date or incomplete. Refresh the page and try again." };
  const s = await signedIn("proposal.removal.cancel.auth");
  if (!s.ok) return s.r;
  const { error } = await s.c.supabase.rpc("cancel_proposal_removal_request", { p_proposal_id: parsed.data.proposalId });
  if (error) return rpcFailure(error, "proposal.removal.cancel", s.c.user.id, { proposalId: parsed.data.proposalId });
  refresh();
  return { ok: true, message: "Request cancelled." };
}

/** An admin approves (removes) or refuses (with a reason) a waiting request. */
export async function decideRemoval(input: unknown): Promise<ActionOutcome> {
  const parsed = z.object({ proposalId: z.uuid(), approve: z.boolean(), note: z.string().trim().max(500, "The note is at most 500 characters.") }).safeParse(input);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Something on this page was out of date or incomplete. Refresh the page and try again." };
  const d = parsed.data;
  if (!d.approve && d.note.length < 3) return { ok: false, message: "Give the reason for refusing (at least 3 characters)." };
  const s = await signedIn("proposal.removal.decide.auth");
  if (!s.ok) return s.r;
  if (!hasRole(s.c.user, "admin")) return { ok: false, message: "Only an admin can decide on a removal request." };
  const { error } = await s.c.supabase.rpc("admin_decide_proposal_removal", { p_proposal_id: d.proposalId, p_approve: d.approve, p_note: d.note });
  if (error) return rpcFailure(error, "proposal.removal.decide", s.c.user.id, { proposalId: d.proposalId, approve: d.approve });
  refresh();
  return d.approve
    ? { ok: true, message: `Removed. It is hidden everywhere and can be restored for ${REMOVAL_DAYS} days under Admin → Removals.` }
    : { ok: true, message: "Request refused. The requester and the owner were alerted." };
}

/** An admin removes a proposal directly, with a reason. */
export async function removeProposal(input: unknown): Promise<ActionOutcome> {
  const parsed = z.object({ proposalId: z.uuid(), reason }).safeParse(input);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Something on this page was out of date or incomplete. Refresh the page and try again." };
  const s = await signedIn("proposal.removal.remove.auth");
  if (!s.ok) return s.r;
  if (!hasRole(s.c.user, "admin")) return { ok: false, message: "Only an admin can remove a proposal." };
  const { error } = await s.c.supabase.rpc("admin_remove_proposal", { p_proposal_id: parsed.data.proposalId, p_reason: parsed.data.reason });
  if (error) return rpcFailure(error, "proposal.removal.remove", s.c.user.id, { proposalId: parsed.data.proposalId });
  refresh();
  return { ok: true, message: `Removed. It is hidden everywhere and can be restored for ${REMOVAL_DAYS} days under Admin → Removals.` };
}

/** An admin brings a removed proposal back within the 30 days. */
export async function restoreProposal(input: unknown): Promise<ActionOutcome> {
  const parsed = z.object({ proposalId: z.uuid() }).safeParse(input);
  if (!parsed.success) return { ok: false, message: "Something on this page was out of date or incomplete. Refresh the page and try again." };
  const s = await signedIn("proposal.removal.restore.auth");
  if (!s.ok) return s.r;
  if (!hasRole(s.c.user, "admin")) return { ok: false, message: "Only an admin can restore a proposal." };
  const { data, error } = await s.c.supabase.rpc("admin_restore_proposal", { p_proposal_id: parsed.data.proposalId });
  if (error) return rpcFailure(error, "proposal.removal.restore", s.c.user.id, { proposalId: parsed.data.proposalId });
  refresh();
  return { ok: true, message: `Restored${data === "draft" ? " as a draft (its review or approval had been cancelled)" : ""}. Its private link stays off.` };
}
