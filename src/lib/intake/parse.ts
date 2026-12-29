/**
 * Strict parsers for money, quantities and percentages typed by people.
 * Anything ambiguous ("5k", "TBD", "5,000-8,000", "about 3000") is refused
 * with a specific message instead of being guessed.
 */

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

export const MAX_PRICE_CENTS = 100_000_000_000; // $1,000,000,000.00

/** "12,500", "12500.5", "$12,500.00" → cents. Empty → null (blank, not zero). */
export function parseMoney(input: string): ParseResult<number | null> {
  const raw = input.trim();
  if (raw === "") return { ok: true, value: null };

  if (/^(tbd|tba|n\/?a|to be (confirmed|decided|determined)|free|-)$/i.test(raw)) {
    return { ok: false, error: "Enter an actual amount. Prices like “TBD” can’t be sent; leave it blank and resolve it before submitting." };
  }
  if (/\d\s*[kmb]\b/i.test(raw) || /\b(thousand|million|billion|grand)\b/i.test(raw)) {
    return { ok: false, error: "Write the full amount in digits (e.g. 5000, not 5k)." };
  }
  if (/\d\s*(-|–|—|to)\s*\$?\s*\d/i.test(raw)) {
    return { ok: false, error: "For a range, choose “Price range” as the pricing type and fill in both the low and high amounts." };
  }
  if (/[€£₦¥]|\b(ngn|naira|eur|gbp|cad|aud)\b/i.test(raw)) {
    return { ok: false, error: "Amounts are in US dollars. Enter the amount in USD." };
  }

  const cleaned = raw.replace(/^\$\s*/, "").replace(/\s*(usd)$/i, "").replace(/\s/g, "");
  if (cleaned.startsWith("-") || cleaned.startsWith("(")) {
    return { ok: false, error: "Amounts can’t be negative. Add a discount line instead." };
  }
  // Digits with optional comma thousands separators and up to 2 decimals.
  if (!/^(\d{1,3}(,\d{3})+|\d+)(\.\d{1,2})?$/.test(cleaned)) {
    if (/\.\d{3,}$/.test(cleaned)) return { ok: false, error: "Use at most 2 decimal places (cents)." };
    return { ok: false, error: "Enter a number like 12500 or 12,500.00." };
  }

  const [whole, fraction = ""] = cleaned.replace(/,/g, "").split(".");
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(cents) || cents > MAX_PRICE_CENTS) {
    return { ok: false, error: "That amount is too large. Check the number." };
  }
  return { ok: true, value: cents };
}

/** "1", "2.5", "0.25" → hundredths. Must be greater than zero. */
export function parseQuantity(input: string): ParseResult<number | null> {
  const raw = input.trim();
  if (raw === "") return { ok: true, value: null };
  if (!/^\d+(\.\d{1,2})?$/.test(raw)) {
    return { ok: false, error: "Quantity must be a number with up to 2 decimals (e.g. 1, 2.5)." };
  }
  const [whole, fraction = ""] = raw.split(".");
  const centi = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (centi <= 0) return { ok: false, error: "Quantity must be more than zero." };
  if (centi > 100_000_000) return { ok: false, error: "Quantity is too large." };
  return { ok: true, value: centi };
}

/** "50", "12.5" (percent) → basis points (5000, 1250). */
export function parsePercent(input: string): ParseResult<number | null> {
  const raw = input.trim().replace(/%$/, "").trim();
  if (raw === "") return { ok: true, value: null };
  if (!/^\d+(\.\d{1,2})?$/.test(raw)) {
    return { ok: false, error: "Enter a percentage like 50 or 12.5." };
  }
  const [whole, fraction = ""] = raw.split(".");
  const bps = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (bps <= 0 || bps > 10_000) return { ok: false, error: "Percentage must be between 0.01 and 100." };
  return { ok: true, value: bps };
}

/** Cents → plain editable text ("12500.00"). */
export function centsToInput(cents: number | null): string {
  if (cents === null) return "";
  return `${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}

export function centiToInput(centi: number | null): string {
  if (centi === null) return "";
  const whole = Math.trunc(centi / 100);
  const fraction = centi % 100;
  return fraction === 0 ? String(whole) : `${whole}.${String(fraction).padStart(2, "0").replace(/0$/, "")}`;
}

export function bpsToInput(bps: number | null): string {
  return centiToInput(bps);
}
