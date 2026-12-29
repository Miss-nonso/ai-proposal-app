/** Shapes shared by the intake form (browser) and the server. */

export type PricingType = "fixed" | "estimate" | "range";
export type Billing = "one_off" | "monthly" | "milestone";
export type TaxTreatment = "exclusive" | "inclusive" | "not_applicable";
export type DepositMode = "none" | "percent";
export type TimelineMode = "duration" | "dates" | "conditional";
export type DurationUnit = "weeks" | "months";

export type LineItem = {
  kind: "item" | "discount";
  description: string;
  /** Hundredths: 100 = 1.00. Null while blank. */
  quantity_centi: number | null;
  unit: string;
  unit_price_cents: number | null;
  /** Only for "range" pricing: the upper bound of the unit price. */
  unit_price_max_cents: number | null;
  billing: Billing;
  is_optional: boolean;
};

export type Intake = {
  company_name: string;
  contact_name: string;
  greeting_name: string;
  client_email: string;
  /** The exact address the salesperson confirmed after a warning. */
  client_email_confirmed: string;
  call_date: string; // YYYY-MM-DD or ""

  client_needs: string;
  project_scope: string;
  goals: string;
  recommended_services: string;
  deliverables: string;
  internal_notes: string;

  pricing_type: PricingType | "";
  tax_treatment: TaxTreatment | "";
  deposit_mode: DepositMode | "";
  deposit_bps: number | null;
  payment_terms: string;
  validity_days: number | null;

  timeline_mode: TimelineMode | "";
  duration_value: number | null;
  duration_unit: DurationUnit | "";
  start_date: string;
  end_date: string;
  start_condition: string;
  timeline_notes: string;
};

export const PAYMENT_TERM_OPTIONS = [
  { key: "deposit_balance_on_delivery", label: "Deposit upfront, balance on delivery" },
  { key: "full_upfront", label: "100% upfront" },
  { key: "monthly_in_advance", label: "Monthly in advance" },
  { key: "milestones", label: "On agreed milestones" },
  { key: "net_14", label: "Invoice on completion, due in 14 days" },
] as const;

export function emptyIntake(): Intake {
  return {
    company_name: "",
    contact_name: "",
    greeting_name: "",
    client_email: "",
    client_email_confirmed: "",
    call_date: "",
    client_needs: "",
    project_scope: "",
    goals: "",
    recommended_services: "",
    deliverables: "",
    internal_notes: "",
    pricing_type: "",
    tax_treatment: "",
    deposit_mode: "",
    deposit_bps: null,
    payment_terms: "",
    validity_days: 30,
    timeline_mode: "",
    duration_value: null,
    duration_unit: "",
    start_date: "",
    end_date: "",
    start_condition: "",
    timeline_notes: "",
  };
}

export function emptyLineItem(billing: Billing = "one_off"): LineItem {
  return {
    kind: "item",
    description: "",
    quantity_centi: 100,
    unit: "",
    unit_price_cents: null,
    unit_price_max_cents: null,
    billing,
    is_optional: false,
  };
}
