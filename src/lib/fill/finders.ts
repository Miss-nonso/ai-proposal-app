/**
 * Code-only finders for "fill in from your files". They run on the raw file
 * text on the server; what they find (amounts, email addresses, dates) is
 * never sent to Claude. Each hit carries the sentence it came from, so the
 * salesperson can check it before using it.
 *
 * Deliberately conservative: anything ambiguous (03/04/2027, a date without a
 * year, a range) is not offered rather than guessed.
 */

export type FoundEmail = { value: string; quote: string };
export type FoundAmount = {
  cents: number;
  currency: "USD" | "OTHER";
  /** As written in the file, e.g. "$4,500" or "5k". */
  raw: string;
  quote: string;
  billing: "monthly" | "one_off" | null;
  /** True when the amount was written with a k/m scale and converted. */
  scaled: boolean;
};
export type FoundDate = { iso: string; raw: string; quote: string };

const MAX_QUOTE = 300;

/** The sentence (or line) around position `at`, trimmed to a readable length. */
export function sentenceAround(text: string, at: number, length = 0): string {
  const before = text.slice(0, at);
  let start = before.lastIndexOf("\n") + 1;
  for (const m of before.matchAll(/[.!?]\s/g)) start = Math.max(start, m.index! + 2);
  const rest = text.slice(at + length);
  const endRel = rest.search(/[.!?](\s|$)|\n/);
  let end = endRel < 0 ? text.length : at + length + endRel + (/[.!?]/.test(rest[endRel] ?? "") ? 1 : 0);
  // Keep long sentences readable: centre on the match.
  if (end - start > MAX_QUOTE) {
    start = Math.max(start, at - 120);
    end = Math.min(end, start + MAX_QUOTE);
  }
  return text.slice(start, end).replace(/\s+/g, " ").trim();
}

// ---------------------------------------------------------------- emails

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)*\.[A-Z]{2,}/gi;

export function findEmails(text: string): FoundEmail[] {
  const seen = new Set<string>();
  const out: FoundEmail[] = [];
  for (const m of text.matchAll(EMAIL_RE)) {
    const value = m[0].replace(/\.+$/, "");
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ value, quote: sentenceAround(text, m.index!, m[0].length) });
  }
  return out;
}

// ---------------------------------------------------------------- amounts

const USD_PREFIX = String.raw`(?:US\$|USD\s?|\$)`;
const OTHER_PREFIX = String.raw`(?:NGN\s?|EUR\s?|GBP\s?|CAD\s?|AUD\s?|AED\s?|CNY\s?|RMB\s?|JPY\s?|INR\s?|₦|€|£|¥|₹|人民币\s?)`;
const NUM = String.raw`\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?`;
// Thousands grouped with spaces or dots, as in much of Europe: 9 000 · 14.000 · 1.234,50
const GROUPED = String.raw`\d{1,3}(?:[ \u00a0\u202f.]\d{3})+(?:,\d{1,2})?`;
const SCALE = String.raw`(?:\s?(k|m|million|thousand)\b)?`;
const AMOUNT_RE = new RegExp(
  String.raw`(${USD_PREFIX}|${OTHER_PREFIX})\s?(${NUM})${SCALE}` +
    String.raw`|\b(${NUM})${SCALE}\s?(USD|dollars?|NGN|naira|EUR|euros?|GBP|pounds?|AED|dirhams?|CNY|RMB|yuan)\b` +
    // Symbol after the number (9 000 €, 150 €, 2,000 元, 60,000 درهم): never US dollars.
    String.raw`|(?<![\d.,])(${GROUPED}|${NUM})\s?(€|£|₦|¥|₹|元|円|درهم)`,
  "gi",
);
const MONTHLY_RE = /\b(?:per|a|each|every|\/)\s?(?:month|mo)\b|\bmonthly\b|\/\s?mo(?:nth)?\b|\bretainer\b|\bsubscription\b|\bp\/?m\b/i;
const ONE_OFF_RE = /\bone[- ]?(?:off|time)\b|\bonce\b|\bupfront\b|\bfixed (?:fee|price)\b|\bsetup\b|\bset-up\b|\bproject fee\b/i;
const RANGE_AFTER_RE = /^\s*(?:-|–|—|to)\s*(?:US\$|USD|\$)?\s?\d/i;

function toCents(num: string, scale: string | undefined): number | null {
  // "9 000", "14.000" and "1.234,50" (grouped thousands) become 9000, 14000 and 1234.50.
  const plain = new RegExp(`^(?:${GROUPED})$`).test(num) ? num.replace(/[ \u00a0\u202f.]/g, "").replace(",", ".") : num.replace(/,/g, "");
  const n = Number(plain);
  if (!Number.isFinite(n)) return null;
  const s = (scale ?? "").toLowerCase();
  const mult = s === "k" || s === "thousand" ? 1_000 : s === "m" || s === "million" ? 1_000_000 : 1;
  const cents = Math.round(n * mult * 100);
  return cents > 0 && cents <= 100_000_000_000 ? cents : null;
}

export function findAmounts(text: string): FoundAmount[] {
  const out: FoundAmount[] = [];
  const seen = new Set<string>();
  const all = [...text.matchAll(AMOUNT_RE)];
  for (const [idx, m] of all.entries()) {
    const [whole, prefix, num1, scale1, num2, scale2, suffix, num3, symbolAfter] = m;
    const num = num1 ?? num2 ?? num3;
    const scale = scale1 ?? scale2;
    const unit = (prefix ?? suffix ?? symbolAfter ?? "").trim().toLowerCase();
    const currency: FoundAmount["currency"] = /^(?:us\$|usd|\$|dollars?)$/.test(unit) ? "USD" : "OTHER";
    // A bare year or count after "$" is unlikely; a range ("$4,000 - $6,000") is ambiguous: skip both ends.
    const after = text.slice(m.index! + whole.length, m.index! + whole.length + 12);
    const before = text.slice(Math.max(0, m.index! - 12), m.index!);
    if (RANGE_AFTER_RE.test(after) || /\d\s*(?:-|–|—|to)\s*$/i.test(before)) continue;
    const cents = toCents(num, scale);
    if (cents === null) continue;
    const quote = sentenceAround(text, m.index!, whole.length);
    const key = `${currency}:${cents}:${quote}`;
    if (seen.has(key)) continue;
    seen.add(key);
    // Billing words count only for this amount: up to the next amount (or 40 characters), never the
    // whole sentence ("$4,500 for the build plus $300 per month" is not two monthly amounts).
    const end = m.index! + whole.length;
    const next = all[idx + 1]?.index ?? Infinity;
    const near = text.slice(m.index!, Math.min(text.length, end + 40, next));
    const alone = all.filter((x) => quote.includes(x[0].trim())).length <= 1;
    const scope = alone ? quote : near;
    const billing = MONTHLY_RE.test(near) || (alone && MONTHLY_RE.test(quote)) ? "monthly" : ONE_OFF_RE.test(scope) ? "one_off" : null;
    out.push({ cents, currency, raw: whole.trim(), quote, billing, scaled: !!scale });
  }
  return out;
}

// ---------------------------------------------------------------- dates

const MONTH_NAMES = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];
const MONTH = String.raw`(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)\.?`;
const DAY = String.raw`(\d{1,2})(?:st|nd|rd|th)?`;
const YEAR = String.raw`(20\d{2})`;
const DATE_RE = new RegExp(
  [
    String.raw`\b${YEAR}-(\d{2})-(\d{2})\b`, // 2027-03-01
    String.raw`\b${MONTH}\s+${DAY},?\s+${YEAR}\b`, // March 1, 2027
    String.raw`\b${DAY}\s+(?:of\s+)?${MONTH},?\s+${YEAR}\b`, // 1 March 2027 · 1st of March, 2027
  ].join("|"),
  "gi",
);

function monthIndex(name: string): number {
  const n = name.toLowerCase().replace(/\.$/, "");
  return MONTH_NAMES.findIndex((m) => m.startsWith(n.slice(0, 3)));
}

function iso(y: number, m: number, d: number): string | null {
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

export function findDates(text: string): FoundDate[] {
  const out: FoundDate[] = [];
  const seen = new Set<string>();
  for (const m of text.matchAll(DATE_RE)) {
    const g = m.slice(1);
    let value: string | null = null;
    if (g[0]) value = iso(Number(g[0]), Number(g[1]), Number(g[2]));
    else if (g[3]) value = iso(Number(g[5]), monthIndex(g[3]) + 1, Number(g[4]));
    else if (g[6]) value = iso(Number(g[8]), monthIndex(g[7]) + 1, Number(g[6]));
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push({ iso: value, raw: m[0], quote: sentenceAround(text, m.index!, m[0].length) });
  }
  return out;
}
