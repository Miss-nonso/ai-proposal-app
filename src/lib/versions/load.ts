import "server-only";
import type { UserClient } from "@/lib/ai/run";
import { createServiceClient } from "@/lib/supabase/admin";
import type { PriceWarning, VersionTotal } from "./content";
import type { ReviewItem } from "./submission";

export type VersionSummary = {
  id: string;
  number: number;
  state: string;
  createdAt: string;
  closedAt: string | null;
  pdfSha256: string;
  decision: { decision: string; comment: string; by: string; at: string; selfApproval: boolean } | null;
};

export type VersionDetail = VersionSummary & {
  proposalId: string;
  reference: string;
  proposalStatus: string;
  clientCompany: string;
  ownerId: string;
  ownerName: string;
  preparedBy: string;
  createdBy: string;
  pdfBytes: number;
  recipientEmail: string;
  recipientName: string;
  replyTo: string;
  emailSubject: string;
  emailBody: string;
  issueDate: string;
  validUntil: string;
  totals: VersionTotal[];
  warnings: PriceWarning[];
  reviewFlags: ReviewItem[];
  flagsAcknowledged: boolean;
  isLatest: boolean;
  /** Set when this version only corrects the address of an earlier one (same PDF). */
  readdressedFrom: { id: string; number: number } | null;
};

export type QueueItem = {
  versionId: string;
  proposalId: string;
  reference: string;
  clientCompany: string;
  number: number;
  ownerId: string;
  ownerName: string;
  createdBy: string;
  submittedAt: string;
  validUntil: string;
  totals: VersionTotal[];
  warnings: number;
  reviewFlags: number;
  isTest: boolean;
};

/** Names for people (profiles are only readable by their owner under RLS). */
async function names(ids: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter(Boolean))];
  if (!unique.length) return new Map();
  const { data, error } = await createServiceClient().from("profiles").select("id, full_name").in("id", unique);
  if (error) throw error;
  return new Map((data ?? []).map((p) => [p.id as string, p.full_name as string]));
}

type ApprovalRow = { version_id: string; decision: string; comment: string; decided_by: string; decided_at: string; self_approval: boolean };

/** All versions of a proposal the user can see, newest first. */
export async function loadVersions(supabase: UserClient, proposalId: string): Promise<VersionSummary[]> {
  const [vRes, aRes] = await Promise.all([
    supabase
      .from("proposal_versions")
      .select("id, number, state, created_at, closed_at, pdf_sha256")
      .eq("proposal_id", proposalId)
      .order("number", { ascending: false }),
    supabase.from("approvals").select("version_id, decision, comment, decided_by, decided_at, self_approval").eq("proposal_id", proposalId),
  ]);
  if (vRes.error) throw vRes.error;
  if (aRes.error) throw aRes.error;
  const approvals = (aRes.data ?? []) as ApprovalRow[];
  const who = await names(approvals.map((a) => a.decided_by));
  return (vRes.data ?? []).map((v) => {
    const a = approvals.find((x) => x.version_id === v.id);
    return {
      id: v.id,
      number: v.number,
      state: v.state,
      createdAt: v.created_at,
      closedAt: v.closed_at,
      pdfSha256: v.pdf_sha256,
      decision: a ? { decision: a.decision, comment: a.comment, by: who.get(a.decided_by) ?? "Unknown", at: a.decided_at, selfApproval: a.self_approval } : null,
    };
  });
}

/** One version with everything the approval screen shows; null if not visible to this user. */
export async function loadVersion(supabase: UserClient, proposalId: string, versionId: string): Promise<VersionDetail | null> {
  if (!/^[0-9a-f-]{36}$/i.test(versionId) || !/^[0-9a-f-]{36}$/i.test(proposalId)) return null;
  const { data: v, error } = await supabase
    .from("proposal_versions")
    .select(
      "id, proposal_id, number, state, created_by, created_at, closed_at, pdf_sha256, pdf_bytes, recipient_email, recipient_name, reply_to, email_subject, email_body, issue_date, valid_until, totals, warnings, review_flags, flags_acknowledged, readdressed_from, proposals (reference, status, owner_id, company_name)",
    )
    .eq("id", versionId)
    .eq("proposal_id", proposalId)
    .maybeSingle();
  if (error) throw error;
  if (!v) return null;
  const p = v.proposals as unknown as { reference: string; status: string; owner_id: string; company_name: string };
  const [all, who] = await Promise.all([loadVersions(supabase, proposalId), names([p.owner_id, v.created_by])]);
  const summary = all.find((x) => x.id === v.id)!;
  return {
    ...summary,
    proposalId: v.proposal_id,
    reference: p.reference,
    proposalStatus: p.status,
    clientCompany: p.company_name,
    ownerId: p.owner_id,
    ownerName: who.get(p.owner_id) ?? "Unknown",
    preparedBy: who.get(v.created_by) ?? "Unknown",
    createdBy: v.created_by,
    pdfBytes: v.pdf_bytes,
    recipientEmail: v.recipient_email,
    recipientName: v.recipient_name,
    replyTo: v.reply_to,
    emailSubject: v.email_subject,
    emailBody: v.email_body,
    issueDate: v.issue_date,
    validUntil: v.valid_until,
    totals: v.totals as VersionTotal[],
    warnings: v.warnings as PriceWarning[],
    reviewFlags: v.review_flags as ReviewItem[],
    flagsAcknowledged: v.flags_acknowledged,
    isLatest: all[0]?.id === v.id,
    readdressedFrom: v.readdressed_from
      ? { id: v.readdressed_from as string, number: all.find((x) => x.id === v.readdressed_from)?.number ?? 0 }
      : null,
  };
}

/** Versions waiting for approval, oldest first (what a manager sees). */
export async function loadApprovalQueue(supabase: UserClient): Promise<QueueItem[]> {
  const { data, error } = await supabase
    .from("proposal_versions")
    .select("id, proposal_id, number, created_by, created_at, valid_until, totals, warnings, review_flags, proposals (reference, company_name, owner_id, is_test)")
    .eq("state", "in_review")
    .order("created_at", { ascending: true })
    .limit(200);
  if (error) throw error;
  const rows = data ?? [];
  const who = await names(rows.flatMap((r) => [(r.proposals as unknown as { owner_id: string }).owner_id, r.created_by]));
  return rows.map((r) => {
    const p = r.proposals as unknown as { reference: string; company_name: string; owner_id: string; is_test: boolean };
    return {
      versionId: r.id,
      proposalId: r.proposal_id,
      reference: p.reference,
      clientCompany: p.company_name,
      number: r.number,
      ownerId: p.owner_id,
      ownerName: who.get(p.owner_id) ?? "Unknown",
      createdBy: r.created_by,
      submittedAt: r.created_at,
      validUntil: r.valid_until,
      totals: r.totals as VersionTotal[],
      warnings: (r.warnings as unknown[]).length,
      reviewFlags: (r.review_flags as unknown[]).length,
      isTest: p.is_test,
    };
  });
}
