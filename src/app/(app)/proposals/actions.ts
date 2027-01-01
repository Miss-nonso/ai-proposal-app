"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { hasRole, lookupCurrentUser, lookupSession } from "@/lib/auth";
import { isSimulatedFailure, reportError } from "@/lib/errors";
import { saveIntakeSchema } from "@/lib/intake/schema";
import type { DuplicateSummary } from "@/lib/intake/validate";

export type SaveResult =
  | { status: "saved"; revision: number; savedAt: string; duplicates: DuplicateSummary[] | null }
  | { status: "stale"; currentRevision: number }
  | { status: "signed_out" }
  | { status: "forbidden"; message: string }
  | { status: "invalid"; message: string }
  | { status: "error"; message: string; reference: string };

/** Creates a new draft proposal owned by the current user and opens it. */
export async function createProposal(formData: FormData) {
  const current = await lookupCurrentUser();
  if (current.status !== "ok") redirect("/login");
  if (!hasRole(current.user, "salesperson")) redirect("/?error=not_salesperson");

  const isTest = formData.get("is_test") === "on";
  const { data, error } = await current.supabase.rpc("create_proposal", { p_is_test: isTest });
  if (error || !data?.[0]) {
    const reported = await reportError(error ?? new Error("create_proposal returned nothing"), {
      area: "proposal.create",
      userId: current.user.id,
      path: "/proposals/new",
    });
    const key = isSimulatedFailure(error) ? "create_failed_simulated" : "create_failed";
    redirect(`/?error=${key}&ref=${reported.reference}`);
  }
  redirect(`/proposals/${data[0].id}`);
}

/**
 * Autosave. Saves only if the browser still holds the latest revision;
 * otherwise reports "stale" and changes nothing.
 */
export async function saveIntake(input: unknown): Promise<SaveResult> {
  const parsed = saveIntakeSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "invalid", message: parsed.error.issues[0]?.message ?? "Some values are not valid." };
  }

  // Autosave runs often, so it uses the light session check; save_intake
  // itself refuses anyone who isn't the active owner of an editable proposal.
  let session;
  try {
    session = await lookupSession();
  } catch (err) {
    const reported = await reportError(err, { area: "intake.save.auth", path: `/proposals/${parsed.data.proposalId}` });
    return { status: "error", message: "Nothing was saved: the service is unavailable. Your changes are kept in this browser.", reference: reported.reference };
  }
  if (!session) return { status: "signed_out" };

  const { proposalId, expectedRevision, intake, lineItems, checkDuplicates } = parsed.data;
  const { supabase, userId } = session;

  const { data, error } = await supabase.rpc("save_intake", {
    p_proposal_id: proposalId,
    p_expected_revision: expectedRevision,
    p_intake: intake,
    p_line_items: lineItems,
  });

  if (error) {
    if (error.code === "PX409") {
      const currentRevision = Number(/stale:(\d+)/.exec(error.message)?.[1] ?? NaN);
      return { status: "stale", currentRevision };
    }
    if (error.code === "42501") {
      return { status: "forbidden", message: error.message };
    }
    if (error.code === "23514" || error.code === "22P02" || error.code === "22007" || error.code === "22008") {
      return { status: "invalid", message: "Some values are out of range or not valid. Check the highlighted fields." };
    }
    const reported = await reportError(error, { area: "intake.save", userId, path: `/proposals/${proposalId}` });
    return {
      status: "error",
      message: "Nothing was saved. Your changes are kept in this browser; saving will retry.",
      reference: reported.reference,
    };
  }

  // Refresh the duplicate warning only when the company name changed.
  let duplicates: DuplicateSummary[] | null = null;
  if (checkDuplicates) {
    const { data: dups, error: dupErr } = await supabase.rpc("find_duplicate_proposals", { p_proposal_id: proposalId });
    if (!dupErr) {
      duplicates = (dups ?? []).map((d: DuplicateSummary) => ({ reference: d.reference, owner_name: d.owner_name, status: d.status }));
    }
  }

  return { status: "saved", revision: Number(data), savedAt: new Date().toISOString(), duplicates };
}

const idSchema = z.uuid();

export async function archiveProposal(proposalId: string): Promise<{ ok: boolean; message?: string; reference?: string }> {
  if (!idSchema.safeParse(proposalId).success) return { ok: false, message: "Something on this page was out of date or incomplete. Refresh the page and try again." };
  const current = await lookupCurrentUser();
  if (current.status !== "ok") return { ok: false, message: "You are signed out. Sign in again and retry." };
  const { error } = await current.supabase.rpc("archive_proposal", { p_proposal_id: proposalId });
  if (error) {
    if (error.code === "42501") return { ok: false, message: error.message };
    const reported = await reportError(error, { area: "proposal.archive", userId: current.user.id, path: `/proposals/${proposalId}` });
    return { ok: false, message: reported.message, reference: reported.reference };
  }
  redirect("/");
}

export type CaseStudyChoiceResult =
  | { status: "saved"; revision: number }
  | { status: "stale"; currentRevision: number }
  | { status: "signed_out" }
  | { status: "forbidden"; message: string }
  | { status: "invalid"; message: string }
  | { status: "error"; message: string; reference: string };

const caseStudyChoiceSchema = z.object({
  proposalId: z.uuid(),
  expectedRevision: z.number().int().min(1),
  ids: z.array(z.uuid()).max(3, "Choose at most 3 case studies."),
});

/**
 * Sets the case studies chosen for a proposal. Like autosave, it only applies
 * to the latest revision; the database checks the owner, the status and that
 * each case study is cleared, raises the revision and logs the change.
 */
export async function setProposalCaseStudies(input: unknown): Promise<CaseStudyChoiceResult> {
  const parsed = caseStudyChoiceSchema.safeParse(input);
  if (!parsed.success) return { status: "invalid", message: parsed.error.issues[0]?.message ?? "Something on this page was out of date or incomplete. Refresh the page and try again." };
  let session;
  try {
    session = await lookupSession();
  } catch (err) {
    const reported = await reportError(err, { area: "intake.case_studies.auth", path: `/proposals/${parsed.data.proposalId}` });
    return { status: "error", message: "Nothing was changed: the service is unavailable.", reference: reported.reference };
  }
  if (!session) return { status: "signed_out" };
  const { proposalId, expectedRevision, ids } = parsed.data;
  const { data, error } = await session.supabase.rpc("set_proposal_case_studies", {
    p_proposal_id: proposalId,
    p_expected_revision: expectedRevision,
    p_ids: ids,
  });
  if (error) {
    if (error.code === "PX409") return { status: "stale", currentRevision: Number(/stale:(\d+)/.exec(error.message)?.[1] ?? NaN) };
    if (error.code === "42501") return { status: "forbidden", message: error.message };
    if (error.code === "22023") return { status: "invalid", message: error.message };
    const reported = await reportError(error, { area: "intake.case_studies", userId: session.userId, path: `/proposals/${proposalId}` });
    return { status: "error", message: `${reported.message} Nothing was changed.`, reference: reported.reference };
  }
  return { status: "saved", revision: Number(data) };
}
