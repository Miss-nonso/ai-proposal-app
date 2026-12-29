import { describe, expect, it } from "vitest";
import { centiToInput, centsToInput, parseMoney, parsePercent, parseQuantity } from "@/lib/intake/parse";

const ok = (v: number | null) => ({ ok: true, value: v });

describe("parseMoney", () => {
  it.each([
    ["12500", 1_250_000],
    ["12,500", 1_250_000],
    ["12,500.00", 1_250_000],
    ["$12,500.5", 1_250_050],
    ["$ 999.99", 99_999],
    ["0.05", 5],
    ["1,234,567.89", 123_456_789],
    ["2500 USD", 250_000],
  ])("accepts %s", (input, cents) => {
    expect(parseMoney(input)).toEqual(ok(cents));
  });

  it("treats blank as not entered (not zero)", () => {
    expect(parseMoney("  ")).toEqual(ok(null));
  });

  it.each([
    ["5k", /full amount/],
    ["5K", /full amount/],
    ["2.5m", /full amount/],
    ["5 thousand", /full amount/],
    ["TBD", /actual amount/],
    ["tba", /actual amount/],
    ["5,000-8,000", /Price range/],
    ["5000 to 8000", /Price range/],
    ["-500", /negative/],
    ["(500)", /negative/],
    ["₦500000", /US dollars/],
    ["£200", /US dollars/],
    ["12.345", /2 decimal/],
    ["12,50", /Enter a number/],
    ["about 3000", /Enter a number/],
    ["1e5", /Enter a number/],
    ["999999999999", /too large/],
  ])("refuses %s", (input, message) => {
    const r = parseMoney(input);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(message);
  });
});

describe("parseQuantity", () => {
  it("parses whole and decimal quantities into hundredths", () => {
    expect(parseQuantity("1")).toEqual(ok(100));
    expect(parseQuantity("2.5")).toEqual(ok(250));
    expect(parseQuantity("0.25")).toEqual(ok(25));
  });
  it("refuses zero, negatives and text", () => {
    expect(parseQuantity("0").ok).toBe(false);
    expect(parseQuantity("-1").ok).toBe(false);
    expect(parseQuantity("two").ok).toBe(false);
    expect(parseQuantity("1.234").ok).toBe(false);
  });
});

describe("parsePercent", () => {
  it("parses percentages into basis points", () => {
    expect(parsePercent("50")).toEqual(ok(5000));
    expect(parsePercent("12.5%")).toEqual(ok(1250));
  });
  it("refuses out-of-range values", () => {
    expect(parsePercent("0").ok).toBe(false);
    expect(parsePercent("150").ok).toBe(false);
  });
});

describe("round trips", () => {
  it("formats stored values back for editing", () => {
    expect(centsToInput(1_250_050)).toBe("12500.50");
    expect(centsToInput(5)).toBe("0.05");
    expect(centiToInput(250)).toBe("2.5");
    expect(centiToInput(100)).toBe("1");
    expect(centiToInput(125)).toBe("1.25");
  });
});
