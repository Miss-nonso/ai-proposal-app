"use server";

import { z } from "zod";
import { lookupCurrentUser } from "@/lib/auth";
import { isSimulatedFailure, reportError } from "@/lib/errors";
import { checkSubmission, submitForApproval, type SubmitResult } from "@/lib/versions/submission";

type Result = { ok: boolean; message: string; reference?: string; stale?: boolean };

async function current(area: string) {
  try {
    const r = await lookupCurrentUser();
    if (r.status === "ok") return r;
    return { status: r.status } as const;
  } catch (err) {
    const rep = await reportError(err, { area });
    return { status: "error", reference: rep.reference } as const;
  }
}

function notOk(c: { status: string; reference?: string }): Result {
  if (c.status === "disabled") return { ok: false, message: "Your account is disabled. Contact your administrator." };
  if (c.status === "error") return { ok: false, message: "The service is unavailable. Try again shortly.", reference: c.reference };
  return { ok: false, message: "You are signed out. Sign in again, then retry." };
}

/** Runs the submission checks without submitting. */
export async function checkSubmit(input: unknown): Promise<SubmitResult> {
  const parsed = z.object({ proposalId: z.uuid() }).safeParse(input);
  if (!parsed.success) return { ok: false, message: "Something on this page was out of date or incomplete. Refresh the page and try again." };
  const c = await current("version.check.auth");
  if (c.status !== "ok") return notOk(c);
  return checkSubmission(c.supabase, c.user, parsed.data.proposalId);
}

/** Freezes a version (PDF built once, hashed, stored) and sends it for approval. */
export async function submitProposal(input: unknown): Promise<SubmitResult> {
  const parsed = z
    .object({
      proposalId: z.uuid(),
      acknowledge: z.boolean(),
      // Optional "about how long did this take?" (metrics); never blocks the submission.
      effortMinutes: z.number().int().min(5).max(12000).nullable().optional(),
    })
    .safeParse(input);
  if (!parsed.success) return { ok: false, message: "Something on this page was out of date or incomplete. Refresh the page and try again." };
  const c = await current("version.submit.auth");
  if (c.status !== "ok") return notOk(c);
  return submitForApproval(c.supabase, c.user, parsed.data);
}

function rpcMessage(error: { code?: string; message: string }): Result | null {
  if (error.code === "PX409") return { ok: false, stale: true, message: error.message };
  if (error.code === "22023") return { ok: false, message: error.message };
  if (error.code === "42501") {
    return {
      ok: false,
      message: /prepared this proposal|Only a manager|Only the salesperson/.test(error.message) ? error.message : "You can’t do this (your access may have changed).",
    };
  }
  return null;
}

/** Approve or request changes on one named version. */
export async function decideVersion(input: unknown): Promise<Result> {
  const parsed = z
    .object({
      versionId: z.uuid(),
      decision: z.enum(["approved", "changes_requested"]),
      comment: z.string().max(2000).default(""),
      acknowledgeWarnings: z.boolean().default(false),
    })
    .safeParse(input);
  if (!parsed.success) return { ok: false, message: "Something on this page was out of date or incomplete. Refresh the page and try again." };
  const c = await current("version.decide.auth");
  if (c.status !== "ok") return notOk(c);
  const d = parsed.data;
  try {
    const { error } = await c.supabase.rpc("decide_version", {
      p_version_id: d.versionId,
      p_decision: d.decision,
      p_comment: d.comment,
      p_acknowledge_warnings: d.acknowledgeWarnings,
    });
    if (error) {
      const known = rpcMessage(error);
      if (known) return known;
      const rep = await reportError(error, { area: "version.decide", userId: c.user.id, details: { versionId: d.versionId } });
      return {
        ok: false,
        reference: rep.reference,
        message: isSimulatedFailure(error) ? rep.message : "The decision could not be saved. Nothing changed; you can try again.",
      };
    }
    return { ok: true, message: d.decision === "approved" ? "Approved. The final PDF can now be downloaded." : "Sent back to the salesperson with your comment." };
  } catch (err) {
    const rep = await reportError(err, { area: "version.decide", userId: c.user.id });
    return { ok: false, message: "The decision could not be saved. Nothing changed; you can try again.", reference: rep.reference };
  }
}

/** Withdraw from review (or reopen an approved version) to edit again. */
export async function withdrawVersion(input: unknown): Promise<Result> {
  const parsed = z.object({ versionId: z.uuid() }).safeParse(input);
  if (!parsed.success) return { ok: false, message: "Something on this page was out of date or incomplete. Refresh the page and try again." };
  const c = await current("version.withdraw.auth");
  if (c.status !== "ok") return notOk(c);
  try {
    const { data, error } = await c.supabase.rpc("withdraw_version", { p_version_id: parsed.data.versionId });
    if (error) {
      const known = rpcMessage(error);
      if (known) return known;
      const rep = await reportError(error, { area: "version.withdraw", userId: c.user.id });
      return { ok: false, message: isSimulatedFailure(error) ? rep.message : "Could not withdraw. Nothing changed; you can try again.", reference: rep.reference };
    }
    return {
      ok: true,
      message: data === "superseded" ? "Reopened. The approval no longer applies; edit and submit again." : "Withdrawn from review. You can edit and submit again.",
    };
  } catch (err) {
    const rep = await reportError(err, { area: "version.withdraw", userId: c.user.id });
    return { ok: false, message: "Could not withdraw. Nothing changed; you can try again.", reference: rep.reference };
  }
}
