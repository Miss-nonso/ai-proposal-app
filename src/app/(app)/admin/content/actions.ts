"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { hasRole, lookupCurrentUser } from "@/lib/auth";
import { caseStudySchema } from "@/lib/content/case-studies";
import { reportError } from "@/lib/errors";

export type ContentResult = { ok: boolean; message: string; fieldErrors?: Record<string, string>; reference?: string; stale?: boolean };

async function requireAdmin() {
  let current: Awaited<ReturnType<typeof lookupCurrentUser>>;
  try {
    current = await lookupCurrentUser();
  } catch (err) {
    const reported = await reportError(err, { area: "content.auth", path: "/admin/content" });
    return { error: { ok: false, message: "The service is unavailable. Try again shortly.", reference: reported.reference } as ContentResult };
  }
  if (current.status === "disabled") return { error: { ok: false, message: "Your account is disabled. Contact your administrator." } as ContentResult };
  if (current.status !== "ok") return { error: { ok: false, message: "You are signed out. Sign in again, then retry." } as ContentResult };
  if (!hasRole(current.user, "admin")) return { error: { ok: false, message: "Only an admin can change the content library." } as ContentResult };
  return { supabase: current.supabase, userId: current.user.id };
}

function failure(error: { code?: string; message: string }): ContentResult | null {
  if (error.code === "22023") return { ok: false, message: error.message };
  if (error.code === "42501") return { ok: false, message: "Only an admin can change the content library." };
  if (error.code === "PX409") return { ok: false, stale: true, message: "Someone else changed this case study since the page loaded. Reload to see their version." };
  return null;
}

const saveInput = z.object({
  id: z.uuid().nullable(),
  expectedRevision: z.number().int().min(1).nullable(),
  value: z.unknown(),
});

/** Adds or changes a case study (the database checks again, records the history and logs it). */
export async function saveCaseStudy(input: unknown): Promise<ContentResult> {
  const parsed = saveInput.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Something on this page was out of date or incomplete. Refresh the page and try again." };
  const value = caseStudySchema.safeParse(parsed.data.value);
  if (!value.success) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of value.error.issues) fieldErrors[issue.path.join(".") || "_"] ??= issue.message;
    return { ok: false, message: "Some fields need fixing.", fieldErrors };
  }
  const admin = await requireAdmin();
  if ("error" in admin) return admin.error!;

  const { error } = await admin.supabase.rpc("admin_save_case_study", {
    p_id: parsed.data.id,
    p_expected_revision: parsed.data.expectedRevision,
    p_value: value.data,
  });
  if (error) {
    const known = failure(error);
    if (known) return known;
    const reported = await reportError(error, { area: "content.case_study", userId: admin.userId, path: "/admin/content" });
    return { ok: false, message: reported.message, reference: reported.reference };
  }
  revalidatePath("/admin/content");
  return {
    ok: true,
    message: parsed.data.id
      ? "Saved. Proposals not yet submitted use the new text; submitted versions keep the text they were frozen with."
      : value.data.cleared
        ? "Case study added. Salespeople can now choose it for a proposal."
        : "Case study added. Mark it cleared for client use before salespeople can choose it.",
  };
}

/** Retires or restores a case study. */
export async function setCaseStudyArchived(input: unknown): Promise<ContentResult> {
  const parsed = z.object({ id: z.uuid(), archived: z.boolean() }).safeParse(input);
  if (!parsed.success) return { ok: false, message: "Something on this page was out of date or incomplete. Refresh the page and try again." };
  const admin = await requireAdmin();
  if ("error" in admin) return admin.error!;
  const { error } = await admin.supabase.rpc("admin_set_case_study_archived", { p_id: parsed.data.id, p_archived: parsed.data.archived });
  if (error) {
    const known = failure(error);
    if (known) return known;
    const reported = await reportError(error, { area: "content.case_study_archive", userId: admin.userId, path: "/admin/content" });
    return { ok: false, message: reported.message, reference: reported.reference };
  }
  revalidatePath("/admin/content");
  return {
    ok: true,
    message: parsed.data.archived
      ? "Retired. It can’t be chosen any more; proposals that chose it must remove it before submitting. Submitted versions are unchanged."
      : "Restored.",
  };
}
