/**
 * Content history: who changed what, when. Each stored revision holds the
 * whole value after the change; "before" comes from the previous revision of
 * the same item. Pure, so it can be unit tested.
 */

export type RevisionRow = {
  id: number;
  content_type: "setting" | "case_study";
  content_key: string;
  value: unknown;
  changed_fields: string[];
  is_baseline: boolean;
  changed_by: string | null;
  changed_at: string;
};

export type FieldChange = { field: string; label: string; before: string; after: string };

export type HistoryEntry = {
  id: number;
  at: string;
  by: string;
  /** "start": the value when history began; "created": a new item; "changed": an edit. */
  kind: "start" | "created" | "changed";
  changes: FieldChange[];
};

const LABELS: Record<string, string> = {
  company_name: "Company name",
  legal_name: "Legal name",
  address: "Address",
  website: "Website",
  phone: "Phone",
  reply_to_mode: "Reply-to",
  reply_to_email: "Reply-to address",
  signatory_mode: "Signatory",
  signatory_name: "Signatory name",
  signatory_title: "Signatory title",
  brand_colour: "Brand colour",
  logo_path: "Logo",
  reference_prefix: "Reference prefix",
  standard_terms: "Standard terms",
  exclusions: "Exclusions",
  client_responsibilities: "Client responsibilities",
  contract_note: "Contract note",
  revision_rounds: "Revision rounds",
  default_validity_days: "Default validity (days)",
  tax_wording: "Tax wording",
  payment_terms: "Payment terms",
  items: "Rate card items",
  max_discount_bps: "Maximum discount",
  title: "Title",
  client_label: "Client description",
  summary: "Summary (sent to the AI)",
  body: "Printed text",
  cleared: "Cleared for client use",
  archived: "Retired",
};

export function fieldLabel(field: string): string {
  return LABELS[field] ?? field.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
}

const MAX_SHOWN = 2_000;

/** A readable version of one field's value. */
export function showValue(field: string, value: unknown): string {
  if (value === undefined || value === null || value === "") return "(empty)";
  if (field === "max_discount_bps" && typeof value === "number") return `${(value / 100).toFixed(2).replace(/\.00$/, "")}%`;
  if (field === "logo_path") return "a logo file";
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (field === "items" && Array.isArray(value)) {
    return value
      .map((it: { service?: string; unit?: string; min_unit_price_cents?: number }) => {
        const price = typeof it.min_unit_price_cents === "number" ? `$${(it.min_unit_price_cents / 100).toFixed(2)}` : "?";
        return `${it.service ?? "?"}${it.unit ? ` (${it.unit})` : ""}: minimum ${price}`;
      })
      .join("\n") || "(none)";
  }
  const s = typeof value === "string" ? value : JSON.stringify(value, null, 1);
  return s.length > MAX_SHOWN ? `${s.slice(0, MAX_SHOWN)}… (${s.length.toLocaleString("en-US")} characters in total)` : s;
}

function field(value: unknown, key: string): unknown {
  if (key === "value") return value;
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>)[key] : undefined;
}

/**
 * Turns the revisions of ONE item (any order) into entries, newest first.
 * The first stored value is shown as the starting point, not as a change.
 */
export function buildHistory(rows: RevisionRow[], names: Map<string, string>): HistoryEntry[] {
  const sorted = [...rows].sort((a, b) => a.id - b.id);
  const out: HistoryEntry[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const r = sorted[i];
    const prev = i > 0 ? sorted[i - 1].value : undefined;
    const first = i === 0;
    const changes: FieldChange[] = first
      ? []
      : r.changed_fields.map((f) => ({ field: f, label: fieldLabel(f), before: showValue(f, field(prev, f)), after: showValue(f, field(r.value, f)) }));
    out.push({
      id: r.id,
      at: r.changed_at,
      by: r.changed_by ? (names.get(r.changed_by) ?? "Unknown user") : "Unknown (before history started)",
      kind: !first ? "changed" : r.is_baseline ? "start" : "created",
      changes,
    });
  }
  return out.reverse();
}
