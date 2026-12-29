import { describe, expect, it } from "vitest";
import { assertCents, formatMoney } from "@/lib/money";

describe("formatMoney", () => {
  it("formats whole cents exactly", () => {
    expect(formatMoney({ cents: 1_250_000, currency: "USD" })).toBe("$12,500.00");
    expect(formatMoney({ cents: 99, currency: "USD" })).toBe("$0.99");
    expect(formatMoney({ cents: 5, currency: "USD" })).toBe("$0.05");
    expect(formatMoney({ cents: 0, currency: "USD" })).toBe("$0.00");
    expect(formatMoney({ cents: 123_456_789, currency: "USD" })).toBe("$1,234,567.89");
  });

  it("formats negative amounts (discount lines)", () => {
    expect(formatMoney({ cents: -150_000, currency: "USD" })).toBe("-$1,500.00");
  });

  it("does not suffer floating-point drift", () => {
    // 0.1 + 0.2 style errors cannot occur: amounts are integers.
    expect(formatMoney({ cents: 10 + 20, currency: "USD" })).toBe("$0.30");
    expect(formatMoney({ cents: 900_719_925_474_099, currency: "USD" })).toBe("$9,007,199,254,740.99");
  });

  it("rejects fractional or unsafe cents", () => {
    expect(() => assertCents(10.5)).toThrow();
    expect(() => assertCents(Number.MAX_SAFE_INTEGER + 2)).toThrow();
    expect(() => formatMoney({ cents: 1.1, currency: "USD" })).toThrow();
  });
});
