import type { Billing, LineItem, PricingType } from "./types";

/**
 * Line total = quantity × unit price, computed with integers only and rounded
 * half-up to the nearest cent. (quantity is in hundredths, price in cents.)
 */
export function lineTotalCents(quantityCenti: number, unitPriceCents: number): number {
  const product = BigInt(quantityCenti) * BigInt(unitPriceCents); // cents × 100
  const total = (product + 50n) / 100n; // half-up for non-negative values
  if (total > BigInt(MAX_LINE_TOTAL_CENTS)) {
    throw new RangeError("Line total exceeds the maximum allowed amount");
  }
  return Number(total);
}

/** Largest line total accepted: $1,000,000,000.00 (keeps every sum exact). */
export const MAX_LINE_TOTAL_CENTS = 100_000_000_000;

export function isLineTotalTooLarge(quantityCenti: number, unitPriceCents: number): boolean {
  return BigInt(quantityCenti) * BigInt(unitPriceCents) > BigInt(MAX_LINE_TOTAL_CENTS) * 100n;
}

export type BillingTotals = {
  billing: Billing;
  /** Sum of required item lines minus discounts. */
  subtotalCents: number;
  discountCents: number;
  totalCents: number;
  /** For range pricing: totals using the high unit prices. */
  totalMaxCents: number | null;
  /** Optional items, shown separately and never included in the total. */
  optionalCents: number;
  itemCount: number;
  /** Discount larger than the subtotal (would go negative). */
  discountExceedsSubtotal: boolean;
};

export const BILLING_LABELS: Record<Billing, string> = {
  one_off: "One-off",
  monthly: "Monthly",
  milestone: "Per milestone",
};

/**
 * Totals per billing type. One-off, monthly and milestone amounts are kept
 * apart and never added together. Incomplete lines are skipped (validation
 * reports them separately).
 */
export function computeTotals(items: LineItem[], pricingType: PricingType | ""): BillingTotals[] {
  const byBilling = new Map<Billing, BillingTotals>();
  const isRange = pricingType === "range";

  for (const item of items) {
    if (item.quantity_centi === null || item.unit_price_cents === null) continue;
    if (
      isLineTotalTooLarge(item.quantity_centi, item.unit_price_cents) ||
      (item.unit_price_max_cents !== null && isLineTotalTooLarge(item.quantity_centi, item.unit_price_max_cents))
    ) {
      continue; // reported by validation
    }
    const t =
      byBilling.get(item.billing) ??
      ({
        billing: item.billing,
        subtotalCents: 0,
        discountCents: 0,
        totalCents: 0,
        totalMaxCents: isRange ? 0 : null,
        optionalCents: 0,
        itemCount: 0,
        discountExceedsSubtotal: false,
      } satisfies BillingTotals);

    const low = lineTotalCents(item.quantity_centi, item.unit_price_cents);
    const high =
      isRange && item.unit_price_max_cents !== null
        ? lineTotalCents(item.quantity_centi, item.unit_price_max_cents)
        : low;

    if (item.kind === "discount") {
      t.discountCents += low;
      if (t.totalMaxCents !== null) t.totalMaxCents -= low;
    } else if (item.is_optional) {
      t.optionalCents += low;
    } else {
      t.subtotalCents += low;
      t.itemCount += 1;
      if (t.totalMaxCents !== null) t.totalMaxCents += high;
    }
    byBilling.set(item.billing, t);
  }

  const order: Billing[] = ["one_off", "milestone", "monthly"];
  return order
    .filter((b) => byBilling.has(b))
    .map((b) => {
      const t = byBilling.get(b)!;
      t.totalCents = t.subtotalCents - t.discountCents;
      t.discountExceedsSubtotal = t.discountCents > t.subtotalCents;
      return t;
    });
}

/** Discount as a share of the subtotal, in basis points (for rate-card warnings). */
export function discountBps(t: BillingTotals): number {
  if (t.subtotalCents <= 0) return 0;
  return Number((BigInt(t.discountCents) * 10_000n) / BigInt(t.subtotalCents));
}
