import "server-only";
import { internalDomainsFrom } from "@/lib/intake/email";
import type { Intake, LineItem } from "@/lib/intake/types";
import type { AttachmentSummary, DuplicateSummary } from "@/lib/intake/validate";
import { createServiceClient } from "@/lib/supabase/admin";
import type { CurrentUser } from "@/lib/auth";

type UserClient = Awaited<ReturnType<typeof import("@/lib/supabase/server").createUserClient>>;

export type AttachmentView = AttachmentSummary & {
  purpose: "supporting" | "old_proposal" | "pasted";
  mime_type: string | null;
  size_bytes: number | null;
  page_count: number | null;
  extracted_chars: number;
  created_at: string;
};

export type ProposalForEdit = {
  id: string;
  reference: string;
  status: string;
  isTest: boolean;
  ownerId: string;
  ownerName: string;
  ownerEmail: string;
  canEdit: boolean;
  revision: number;
  updatedAt: string;
  intake: Intake;
  lineItems: LineItem[];
  attachments: AttachmentView[];
  duplicates: DuplicateSummary[];
  internalDomains: string[];
  timeZone: string;
};

const INTAKE_COLUMNS =
  "revision, updated_at, company_name, contact_name, greeting_name, client_email, client_email_confirmed, call_date, client_needs, project_scope, goals, recommended_services, deliverables, internal_notes, pricing_type, tax_treatment, deposit_mode, deposit_bps, payment_terms, validity_days, timeline_mode, duration_value, duration_unit, start_date, end_date, start_condition, timeline_notes";

/**
 * Loads everything the intake workspace needs, through row-level security.
 * Returns null when the proposal doesn't exist or the user can't see it
 * (the page then shows "not found" — never someone else's data).
 */
export async function loadProposalForEdit(
  supabase: UserClient,
  user: CurrentUser,
  proposalId: string,
): Promise<ProposalForEdit | null> {
  if (!/^[0-9a-f-]{36}$/i.test(proposalId)) return null;

  const { data: proposal, error: pErr } = await supabase
    .from("proposals")
    .select("id, reference, status, is_test, owner_id")
    .eq("id", proposalId)
    .maybeSingle();
  if (pErr) throw pErr;
  if (!proposal) return null;

  const service = createServiceClient();
  const [intakeRes, itemsRes, attRes, dupRes, ownerRes, canEditRes, domainsRes, tzRes] = await Promise.all([
    supabase.from("proposal_intakes").select(INTAKE_COLUMNS).eq("proposal_id", proposalId).single(),
    supabase
      .from("proposal_line_items")
      .select("kind, description, quantity_centi, unit, unit_price_cents, unit_price_max_cents, billing, is_optional")
      .eq("proposal_id", proposalId)
      .order("position"),
    supabase
      .from("attachments")
      .select("id, file_name, purpose, mime_type, size_bytes, status, status_reason, page_count, is_internal, sensitive_terms, extracted_text, created_at")
      .eq("proposal_id", proposalId)
      .order("created_at"),
    supabase.rpc("find_duplicate_proposals", { p_proposal_id: proposalId }),
    // Owner name/email: the owner may be someone else when a manager views it.
    service.from("profiles").select("full_name, email").eq("id", proposal.owner_id).single(),
    supabase.rpc("can_edit_proposal", { p_proposal_id: proposalId }),
    // Company domains of our own users (never shown; used to flag internal addresses).
    service.from("profiles").select("email"),
    supabase.from("app_settings").select("value").eq("key", "business_timezone").maybeSingle(),
  ]);

  for (const r of [intakeRes, itemsRes, attRes, dupRes, ownerRes, canEditRes, domainsRes, tzRes]) {
    if (r.error) throw r.error;
  }

  const i = intakeRes.data!;
  const intake: Intake = {
    company_name: i.company_name,
    contact_name: i.contact_name,
    greeting_name: i.greeting_name,
    client_email: i.client_email,
    client_email_confirmed: i.client_email_confirmed,
    call_date: i.call_date ?? "",
    client_needs: i.client_needs,
    project_scope: i.project_scope,
    goals: i.goals,
    recommended_services: i.recommended_services,
    deliverables: i.deliverables,
    internal_notes: i.internal_notes,
    pricing_type: i.pricing_type ?? "",
    tax_treatment: i.tax_treatment ?? "",
    deposit_mode: i.deposit_mode ?? "",
    deposit_bps: i.deposit_bps,
    payment_terms: i.payment_terms ?? "",
    validity_days: i.validity_days,
    timeline_mode: i.timeline_mode ?? "",
    duration_value: i.duration_value,
    duration_unit: i.duration_unit ?? "",
    start_date: i.start_date ?? "",
    end_date: i.end_date ?? "",
    start_condition: i.start_condition,
    timeline_notes: i.timeline_notes,
  };

  const lineItems: LineItem[] = (itemsRes.data ?? []).map((li) => ({
    kind: li.kind,
    description: li.description,
    quantity_centi: li.quantity_centi,
    unit: li.unit,
    unit_price_cents: li.unit_price_cents === null ? null : Number(li.unit_price_cents),
    unit_price_max_cents: li.unit_price_max_cents === null ? null : Number(li.unit_price_max_cents),
    billing: li.billing,
    is_optional: li.is_optional,
  }));

  const attachments: AttachmentView[] = (attRes.data ?? []).map((a) => ({
    id: a.id,
    file_name: a.file_name,
    purpose: a.purpose,
    mime_type: a.mime_type,
    size_bytes: a.size_bytes,
    status: a.status,
    status_reason: a.status_reason,
    page_count: a.page_count,
    is_internal: a.is_internal,
    sensitive_terms: a.sensitive_terms ?? [],
    extracted_chars: a.extracted_text?.length ?? 0,
    created_at: a.created_at,
  }));

  return {
    id: proposal.id,
    reference: proposal.reference,
    status: proposal.status,
    isTest: proposal.is_test,
    ownerId: proposal.owner_id,
    ownerName: ownerRes.data!.full_name,
    ownerEmail: ownerRes.data!.email,
    canEdit: canEditRes.data === true && proposal.owner_id === user.id,
    revision: i.revision,
    updatedAt: i.updated_at,
    intake,
    lineItems,
    attachments,
    duplicates: (dupRes.data ?? []).map((d: DuplicateSummary) => ({
      reference: d.reference,
      owner_name: d.owner_name,
      status: d.status,
    })),
    internalDomains: [...internalDomainsFrom((domainsRes.data ?? []).map((p) => p.email))],
    timeZone: typeof tzRes.data?.value === "string" ? tzRes.data.value : "Africa/Lagos",
  };
}
