import "server-only";
import type { UserClient } from "@/lib/ai/run";
import type { LineItem, PricingType } from "@/lib/intake/types";
import { createServiceClient } from "@/lib/supabase/admin";
import { isOutcome } from "@/lib/proposals/outcome";
import { versionTotals, type VersionTotal } from "@/lib/versions/content";
import type { RegisterRow } from "./filter";

export const REGISTER_LIMIT = 500;

type RawRow = {
  id: string;
  reference: string;
  company_name: string | null;
  status: string;
  is_test: boolean;
  owner_id: string;
  created_at: string;
  updated_at: string;
  pricing_type: string | null;
  items: Array<Omit<LineItem, "unit_price_cents" | "unit_price_max_cents"> & { unit_price_cents: number | string | null; unit_price_max_cents: number | string | null }>;
  latest_version: { number: number; state: string; submitted_at: string; totals: VersionTotal[] } | null;
  outcome: string | null;
  outcome_reason: string | null;
  follow_up_on: string | null;
  first_sent_at: string | null;
};

/**
 * Every proposal the user may see (row-level security decides), newest first,
 * capped at REGISTER_LIMIT. Open versions show their frozen totals; otherwise
 * totals are computed from the working line items.
 */
export async function loadRegister(supabase: UserClient): Promise<{ rows: RegisterRow[]; capped: boolean }> {
  const { data, error } = await supabase.rpc("register_rows", { p_limit: REGISTER_LIMIT });
  if (error) throw error;
  const raw = (data ?? []) as RawRow[];

  const ownerIds = [...new Set(raw.map((r) => r.owner_id))];
  const owners = new Map<string, string>();
  if (ownerIds.length) {
    // Profiles are private under RLS; only names of owners of visible proposals are read.
    const { data: profiles, error: pErr } = await createServiceClient().from("profiles").select("id, full_name").in("id", ownerIds);
    if (pErr) throw pErr;
    for (const p of profiles ?? []) owners.set(p.id as string, p.full_name as string);
  }

  const rows = raw.map((r): RegisterRow => {
    const v = r.latest_version;
    const frozen = !!v && (v.state === "in_review" || v.state === "approved") && Array.isArray(v.totals);
    const lines: LineItem[] = (r.items ?? []).map((li) => ({
      ...li,
      unit_price_cents: li.unit_price_cents === null ? null : Number(li.unit_price_cents),
      unit_price_max_cents: li.unit_price_max_cents === null ? null : Number(li.unit_price_max_cents),
    }));
    return {
      id: r.id,
      reference: r.reference,
      company: r.company_name ?? "",
      status: r.status,
      isTest: r.is_test,
      ownerId: r.owner_id,
      ownerName: owners.get(r.owner_id) ?? "Unknown",
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      version: v ? { number: v.number, state: v.state, submittedAt: v.submitted_at } : null,
      totals: frozen ? v!.totals : versionTotals({ pricing_type: (r.pricing_type ?? "") as PricingType | "" }, lines),
      totalsFrozen: frozen,
      outcome: isOutcome(r.outcome) ? r.outcome : null,
      outcomeReason: r.outcome_reason,
      followUpOn: r.follow_up_on,
      firstSentAt: r.first_sent_at ?? null,
    };
  });
  return { rows, capped: raw.length >= REGISTER_LIMIT };
}
