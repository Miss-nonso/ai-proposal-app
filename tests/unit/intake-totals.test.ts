import { describe, expect, it } from "vitest";
import { computeTotals, discountBps, isLineTotalTooLarge, lineTotalCents } from "@/lib/intake/totals";
import { emptyLineItem, type LineItem } from "@/lib/intake/types";

const item = (over: Partial<LineItem>): LineItem => ({ ...emptyLineItem(), description: "x", ...over });

describe("lineTotalCents", () => {
  it("multiplies with integers and rounds half-up", () => {
    expect(lineTotalCents(100, 1_250_000)).toBe(1_250_000);
    expect(lineTotalCents(250, 10_000)).toBe(25_000); // 2.5 × $100
    expect(lineTotalCents(150, 333)).toBe(500); // 1.5 × $3.33 = $4.995 → $5.00
    expect(lineTotalCents(33, 1)).toBe(0); // 0.33 × $0.01 = 0.0033 → $0.00
    expect(lineTotalCents(50, 1)).toBe(1); // 0.5 × $0.01 → half-up
  });
  it("is exact up to the $1 billion line limit and refuses anything larger", () => {
    expect(lineTotalCents(100_000, 100_000_000)).toBe(100_000_000_000); // 1,000 × $1,000,000
    expect(lineTotalCents(333, 3_003_003_003)).toBe(10_000_000_000); // 3.33 × $30,030,030.03 → exact, half-up
    expect(() => lineTotalCents(100_000_000, 100_000_000_000)).toThrow(RangeError);
    expect(isLineTotalTooLarge(100_000_000, 100_000_000_000)).toBe(true);
    expect(computeTotals([item({ quantity_centi: 100_000_000, unit_price_cents: 100_000_000_000 })], "fixed")).toEqual([]);
  });
});

describe("computeTotals", () => {
  it("never adds one-off and monthly amounts together", () => {
    const totals = computeTotals(
      [
        item({ unit_price_cents: 500_000, billing: "one_off" }),
        item({ unit_price_cents: 150_000, billing: "monthly" }),
        item({ unit_price_cents: 100_000, billing: "one_off", quantity_centi: 200 }),
      ],
      "fixed",
    );
    expect(totals.map((t) => [t.billing, t.totalCents])).toEqual([
      ["one_off", 700_000],
      ["monthly", 150_000],
    ]);
  });

  it("subtracts discounts within their billing type and keeps optional items out of the total", () => {
    const [oneOff] = computeTotals(
      [
        item({ unit_price_cents: 1_000_000 }),
        item({ kind: "discount", unit_price_cents: 100_000 }),
        item({ unit_price_cents: 250_000, is_optional: true }),
      ],
      "fixed",
    );
    expect(oneOff.subtotalCents).toBe(1_000_000);
    expect(oneOff.discountCents).toBe(100_000);
    expect(oneOff.totalCents).toBe(900_000);
    expect(oneOff.optionalCents).toBe(250_000);
    expect(discountBps(oneOff)).toBe(1000); // 10%
  });

  it("computes low and high totals for range pricing", () => {
    const [t] = computeTotals(
      [
        item({ unit_price_cents: 500_000, unit_price_max_cents: 800_000 }),
        item({ unit_price_cents: 100_000, unit_price_max_cents: 150_000, quantity_centi: 200 }),
      ],
      "range",
    );
    expect(t.totalCents).toBe(700_000);
    expect(t.totalMaxCents).toBe(1_100_000);
  });

  it("flags a discount larger than the subtotal", () => {
    const [t] = computeTotals([item({ unit_price_cents: 100 }), item({ kind: "discount", unit_price_cents: 500 })], "fixed");
    expect(t.discountExceedsSubtotal).toBe(true);
  });

  it("skips incomplete lines", () => {
    expect(computeTotals([item({ unit_price_cents: null })], "fixed")).toEqual([]);
  });
});
