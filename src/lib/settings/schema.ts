/**
 * Admin settings: shapes, validation and defaults. The database validates the
 * same rules again (validate_setting) — this copy gives friendly form errors.
 */
import { z } from "zod";
import { PAYMENT_TERM_OPTIONS } from "@/lib/intake/types";

export const PAYMENT_TERM_KEYS = PAYMENT_TERM_OPTIONS.map((o) => o.key) as [string, ...string[]];

/** A whole number in a range, with a message the admin can act on. */
const whole = (min: number, max: number, range = `between ${min} and ${max}`) =>
  z
    .number({ error: "Enter a number" })
    .int("Whole numbers only")
    .min(min, `Must be ${range}`)
    .max(max, `Must be ${range}`);
const text = (max: number) => z.string().trim().max(max, `At most ${max.toLocaleString("en-US")} characters`);

export const businessProfileSchema = z
  .object({
    company_name: text(200),
    legal_name: text(200),
    address: text(500),
    website: text(200),
    phone: text(200),
    reply_to_mode: z.enum(["salesperson", "fixed"]),
    reply_to_email: text(320),
    signatory_mode: z.enum(["owner", "named"]),
    signatory_name: text(200),
    signatory_title: text(200),
    brand_colour: z.string().regex(/^#[0-9A-Fa-f]{6}$/, "Use a colour like #1F3A5F"),
    reference_prefix: z.string().regex(/^[A-Z]{2,6}$/, "2 to 6 capital letters, e.g. PRO"),
  })
  .superRefine((v, ctx) => {
    if (v.reply_to_mode === "fixed" && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v.reply_to_email)) {
      ctx.addIssue({ code: "custom", path: ["reply_to_email"], message: "Enter the reply-to email address" });
    }
    if (v.signatory_mode === "named" && !v.signatory_name) {
      ctx.addIssue({ code: "custom", path: ["signatory_name"], message: "Enter the signatory’s name" });
    }
  });

export type BusinessProfile = z.infer<typeof businessProfileSchema> & { logo_path: string | null };

export const proposalTermsSchema = z.object({
  standard_terms: text(20000),
  exclusions: text(5000),
  client_responsibilities: text(5000),
  contract_note: text(1000),
  revision_rounds: whole(0, 10),
  default_validity_days: whole(1, 180),
  tax_wording: z.object({
    exclusive: text(500).min(1, "Required"),
    inclusive: text(500).min(1, "Required"),
    not_applicable: text(500).min(1, "Required"),
  }),
  payment_terms: z
    .record(z.enum(PAYMENT_TERM_KEYS), z.object({ enabled: z.boolean(), label: text(300).min(1, "Required") }))
    .refine((r) => Object.values(r).some((x) => x.enabled), "Enable at least one payment term"),
});
export type ProposalTerms = z.infer<typeof proposalTermsSchema>;

export const rateCardSchema = z.object({
  items: z
    .array(
      z.object({
        service: text(200).min(1, "Service name required"),
        unit: text(40),
        min_unit_price_cents: whole(0, 100_000_000_000, "between $0 and $1,000,000,000"),
      }),
    )
    .max(200),
  max_discount_bps: whole(0, 10_000, "between 0% and 100%"),
});
export type RateCard = z.infer<typeof rateCardSchema>;

export const aiSettingsSchema = z.object({
  daily_spend_cap_micro_usd: whole(0, 50_000_000, "between $0 and $50"),
  drafts_per_proposal_per_day: whole(0, 50),
  analyses_per_proposal_per_day: whole(0, 50),
  sections_per_proposal_per_day: whole(0, 200),
  analysis_model: z.enum(["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"]),
  draft_model: z.enum(["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"]),
  analysis_effort: z.enum(["low", "medium", "high"]),
  draft_effort: z.enum(["low", "medium", "high"]),
});
export type AiSettingsValue = z.infer<typeof aiSettingsSchema>;

export const DEFAULT_PROFILE: BusinessProfile = {
  company_name: "",
  legal_name: "",
  address: "",
  website: "",
  phone: "",
  reply_to_mode: "salesperson",
  reply_to_email: "",
  signatory_mode: "owner",
  signatory_name: "",
  signatory_title: "",
  brand_colour: "#1F3A5F",
  logo_path: null,
  reference_prefix: "PRO",
};

export const DEFAULT_TERMS: ProposalTerms = {
  standard_terms: "",
  exclusions: "",
  client_responsibilities: "",
  contract_note: "This proposal is not a contract. A formal agreement will follow acceptance of this proposal.",
  revision_rounds: 2,
  default_validity_days: 30,
  tax_wording: {
    exclusive: "Prices exclude applicable taxes.",
    inclusive: "Prices include applicable taxes.",
    not_applicable: "No taxes apply to these prices.",
  },
  payment_terms: Object.fromEntries(PAYMENT_TERM_OPTIONS.map((o) => [o.key, { enabled: true, label: o.label }])),
};

export const DEFAULT_RATE_CARD: RateCard = { items: [], max_discount_bps: 1500 };

/** Everything that shapes the printed proposal. Frozen with each version in 1.5. */
export type SettingsSnapshot = {
  profile: BusinessProfile;
  terms: ProposalTerms;
  rateCard: RateCard;
  timeZone: string;
  selfApproval: boolean;
};

function merge<T extends object>(defaults: T, value: unknown): T {
  return value && typeof value === "object" && !Array.isArray(value) ? { ...defaults, ...(value as Partial<T>) } : defaults;
}

/** Builds a snapshot from app_settings rows, falling back to defaults for anything missing. */
export function snapshotFromRows(rows: { key: string; value: unknown }[]): SettingsSnapshot {
  const by = new Map(rows.map((r) => [r.key, r.value]));
  const terms = merge(DEFAULT_TERMS, by.get("proposal_terms"));
  return {
    profile: merge(DEFAULT_PROFILE, by.get("business_profile")),
    terms: {
      ...terms,
      tax_wording: merge(DEFAULT_TERMS.tax_wording, terms.tax_wording),
      payment_terms: merge(DEFAULT_TERMS.payment_terms, terms.payment_terms),
    },
    rateCard: merge(DEFAULT_RATE_CARD, by.get("rate_card")),
    timeZone: typeof by.get("business_timezone") === "string" ? (by.get("business_timezone") as string) : "Africa/Lagos",
    selfApproval: Boolean((by.get("self_approval") as { enabled?: boolean } | undefined)?.enabled),
  };
}

/** Settings a proposal can't be submitted without (checked again in 1.5). */
export function missingRequiredSettings(s: SettingsSnapshot): string[] {
  const out: string[] = [];
  if (!s.profile.company_name) out.push("Company name");
  if (s.profile.signatory_mode === "named" && !s.profile.signatory_name) out.push("Signatory name");
  if (!s.terms.standard_terms) out.push("Standard terms");
  return out;
}
