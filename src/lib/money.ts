/**
 * Money is always integer minor units (cents) plus a currency code.
 * No floating-point arithmetic anywhere.
 */
export type Currency = "USD";

export type Money = { cents: number; currency: Currency };

export function assertCents(value: number): number {
  if (!Number.isSafeInteger(value)) {
    throw new Error(`Money must be a whole number of cents, got ${value}`);
  }
  return value;
}

const formatters: Record<Currency, Intl.NumberFormat> = {
  USD: new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }),
};

/** 1250000 → "$12,500.00". Uses integer division, never floats for the amount. */
export function formatMoney({ cents, currency }: Money): string {
  assertCents(cents);
  const negative = cents < 0;
  const abs = Math.abs(cents);
  const whole = Math.trunc(abs / 100);
  const fraction = abs % 100;
  // Intl formats the whole-dollar part (safe: integer), then we append exact cents.
  const wholeFormatted = formatters[currency].format(whole).replace(/\.00$/, "");
  const result = `${wholeFormatted}.${fraction.toString().padStart(2, "0")}`;
  return negative ? `-${result}` : result;
}
