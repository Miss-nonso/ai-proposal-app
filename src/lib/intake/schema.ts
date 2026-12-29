import { z } from "zod";

/**
 * Server-side shape check for an intake save. It checks types and bounds only;
 * business rules (missing price, past dates…) are reported by validateIntake
 * and enforced at submission, so a half-finished draft can still be saved.
 */
const text = (max: number) => z.string().max(max);
const isoDateOrEmpty = z.union([z.literal(""), z.iso.date()]);
const intOrNull = (min: number, max: number) => z.number().int().min(min).max(max).nullable();

export const intakeSchema = z.object({
  company_name: text(300),
  contact_name: text(200),
  greeting_name: text(100),
  client_email: text(320),
  client_email_confirmed: text(320),
  call_date: isoDateOrEmpty,
  client_needs: text(20000),
  project_scope: text(20000),
  goals: text(10000),
  recommended_services: text(10000),
  deliverables: text(10000),
  internal_notes: text(20000),
  pricing_type: z.enum(["", "fixed", "estimate", "range"]),
  tax_treatment: z.enum(["", "exclusive", "inclusive", "not_applicable"]),
  deposit_mode: z.enum(["", "none", "percent"]),
  deposit_bps: intOrNull(1, 10_000),
  payment_terms: text(60),
  validity_days: intOrNull(1, 180),
  timeline_mode: z.enum(["", "duration", "dates", "conditional"]),
  duration_value: intOrNull(1, 520),
  duration_unit: z.enum(["", "weeks", "months"]),
  start_date: isoDateOrEmpty,
  end_date: isoDateOrEmpty,
  start_condition: text(500),
  timeline_notes: text(5000),
});

export const lineItemSchema = z
  .object({
    kind: z.enum(["item", "discount"]),
    description: text(500),
    quantity_centi: intOrNull(1, 100_000_000),
    unit: text(40),
    unit_price_cents: intOrNull(0, 100_000_000_000),
    unit_price_max_cents: intOrNull(0, 100_000_000_000),
    billing: z.enum(["one_off", "monthly", "milestone"]),
    is_optional: z.boolean(),
  });
// "High below low" is allowed in a draft; validateIntake blocks it at submission.

export const saveIntakeSchema = z.object({
  proposalId: z.uuid(),
  expectedRevision: z.number().int().min(1),
  intake: intakeSchema,
  lineItems: z.array(lineItemSchema).max(200),
  /** True when the company name changed since the last save. */
  checkDuplicates: z.boolean().default(false),
});

export type SaveIntakeInput = z.infer<typeof saveIntakeSchema>;
