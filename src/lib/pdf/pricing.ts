/**
 * The pricing section as printed: rows, totals and wording, all computed by
 * code from saved fields (integer cents only). Claude never sees or writes it.
 */
import { formatMoney } from "@/lib/money";
import { BILLING_LABELS, computeTotals, lineTotalCents } from "@/lib/intake/totals";
import type { Billing, Intake, LineItem } from "@/lib/intake/types";
import type { ProposalTerms } from "@/lib/settings/schema";

const usd = (cents: number) => formatMoney({ cents, currency: "USD" });

export type PriceRow = {
  description: string;
  quantity: string;
  unitPrice: string;
  amount: string;
  isDiscount: boolean;
};

export type PriceGroup = {
  billing: Billing;
  heading: string;
  rows: PriceRow[];
  optionalRows: PriceRow[];
  subtotal: string | null;
  discount: string | null;
  totalLabel: string;
  total: string;
};

export type PricingView = {
  intro: string;
  groups: PriceGroup[];
  notes: string[];
  empty: boolean;
};

const GROUP_HEADING: Record<Billing, string> = { one_off: "One-off", milestone: "Milestone payments", monthly: "Monthly" };
const TOTAL_LABEL: Record<Billing, string> = { one_off: "Total (one-off)", milestone: "Total of milestones", monthly: "Total per month" };

function quantityText(centi: number | null): string {
  if (centi === null) return "";
  const whole = Math.trunc(centi / 100);
  const frac = centi % 100;
  return frac === 0 ? String(whole) : `${whole}.${String(frac).padStart(2, "0").replace(/0$/, "")}`;
}

/** Percentage of cents in basis points, rounded half-up to the cent (integers only). */
export function percentOf(cents: number, bps: number): number {
  return Number((BigInt(cents) * BigInt(bps) + 5_000n) / 10_000n);
}

export function bpsText(bps: number): string {
  const whole = Math.trunc(bps / 100);
  const frac = bps % 100;
  return frac === 0 ? `${whole}%` : `${whole}.${String(frac).padStart(2, "0").replace(/0$/, "")}%`;
}

export function buildPricing(intake: Pick<Intake, "pricing_type" | "tax_treatment" | "deposit_mode" | "deposit_bps" | "payment_terms">, lines: LineItem[], terms: ProposalTerms): PricingView {
  const isRange = intake.pricing_type === "range";
  const complete = lines.filter((l) => l.description.trim() && l.quantity_centi !== null && l.unit_price_cents !== null);
  const totals = computeTotals(complete, intake.pricing_type);

  const groups: PriceGroup[] = totals.map((t) => {
    const inGroup = complete.filter((l) => l.billing === t.billing);
    const toRow = (l: LineItem): PriceRow => {
      const low = lineTotalCents(l.quantity_centi!, l.unit_price_cents!);
      const high = isRange && l.unit_price_max_cents !== null ? lineTotalCents(l.quantity_centi!, l.unit_price_max_cents) : null;
      const isDiscount = l.kind === "discount";
      return {
        description: l.description.trim(),
        quantity: isDiscount ? "" : quantityText(l.quantity_centi),
        unitPrice: isDiscount
          ? ""
          : `${high !== null ? `${usd(l.unit_price_cents!)} – ${usd(l.unit_price_max_cents!)}` : usd(l.unit_price_cents!)}${l.unit.trim() ? ` per ${l.unit.trim()}` : ""}`,
        amount: isDiscount ? `-${usd(low)}` : high !== null ? `${usd(low)} – ${usd(high)}` : usd(low),
        isDiscount,
      };
    };
    const rows = inGroup.filter((l) => !(l.kind === "item" && l.is_optional)).map(toRow);
    const optionalRows = inGroup.filter((l) => l.kind === "item" && l.is_optional).map(toRow);
    const total = t.totalMaxCents !== null && t.totalMaxCents !== t.totalCents ? `${usd(t.totalCents)} – ${usd(t.totalMaxCents)}` : usd(t.totalCents);
    return {
      billing: t.billing,
      heading: GROUP_HEADING[t.billing] ?? BILLING_LABELS[t.billing],
      rows,
      optionalRows,
      subtotal: t.discountCents > 0 ? usd(t.subtotalCents) : null,
      discount: t.discountCents > 0 ? `-${usd(t.discountCents)}` : null,
      totalLabel: TOTAL_LABEL[t.billing],
      total,
    };
  });

  const notes: string[] = [];
  if (groups.length > 1) notes.push("One-off, milestone and monthly amounts are shown separately and are not added together.");
  if (groups.some((g) => g.optionalRows.length)) notes.push("Optional items are not included in the totals.");
  const oneOff = totals.find((t) => t.billing === "one_off");
  if (intake.deposit_mode === "percent" && intake.deposit_bps && oneOff && oneOff.totalCents > 0) {
    notes.push(
      isRange && oneOff.totalMaxCents !== null && oneOff.totalMaxCents !== oneOff.totalCents
        ? `A deposit of ${bpsText(intake.deposit_bps)} of the final one-off total is due on acceptance.`
        : `A deposit of ${bpsText(intake.deposit_bps)} of the one-off total (${usd(percentOf(oneOff.totalCents, intake.deposit_bps))}) is due on acceptance.`,
    );
  }
  const payment = intake.payment_terms ? terms.payment_terms[intake.payment_terms] : undefined;
  if (payment?.label) notes.push(`Payment terms: ${payment.label}`);
  if (intake.tax_treatment && terms.tax_wording[intake.tax_treatment]) notes.push(terms.tax_wording[intake.tax_treatment]);
  notes.push("All amounts are in US dollars (USD).");

  const intro =
    intake.pricing_type === "estimate"
      ? "The estimated cost for this engagement is set out below. Final amounts may change if the scope changes; we will agree any change with you first."
      : intake.pricing_type === "range"
        ? "The cost for this engagement falls within the ranges below. We will confirm the final amount with you before work starts."
        : "The fixed price for this engagement is set out below.";

  return { intro, groups, notes, empty: groups.length === 0 };
}

export function timelineText(intake: Pick<Intake, "timeline_mode" | "duration_value" | "duration_unit" | "start_date" | "end_date" | "start_condition">, formatDate: (iso: string) => string): string[] {
  const out: string[] = [];
  if (intake.timeline_mode === "duration" && intake.duration_value && intake.duration_unit) {
    const unit = intake.duration_value === 1 ? intake.duration_unit.replace(/s$/, "") : intake.duration_unit;
    out.push(`We estimate the work will take ${intake.duration_value} ${unit} from the start date.`);
  } else if (intake.timeline_mode === "dates" && intake.start_date && intake.end_date) {
    out.push(`Planned start: ${formatDate(intake.start_date)}. Planned completion: ${formatDate(intake.end_date)}.`);
  } else if (intake.timeline_mode === "conditional") {
    out.push("Dates will be confirmed once the start condition below is met.");
  }
  if (intake.start_condition.trim()) out.push(intake.start_condition.trim());
  return out;
}
