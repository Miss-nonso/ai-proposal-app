/**
 * Models the app may call, their prices and cost arithmetic.
 * Prices: USD per million tokens (Anthropic first-party list prices,
 * checked 2026-12-30). Costs are kept as integer micro-USD (1 USD = 1,000,000).
 */

export type ModelId = "claude-opus-5-5" | "claude-sonnet-5-5" | "claude-haiku-5-5";
export type Effort = "low" | "medium" | "high";

type Price = { input: number; output: number; cacheRead: number; cacheWrite: number };

/** Models an admin may choose in settings. */
export const ALLOWED_MODELS: Record<ModelId, { label: string; supportsFallback: boolean }> = {
  "claude-opus-5-5": { label: "Claude Opus 5.5", supportsFallback: true },
  "claude-sonnet-5-5": { label: "Claude Sonnet 5.5", supportsFallback: true },
  "claude-haiku-5-5": { label: "Claude Haiku 5.5", supportsFallback: false },
};

const PRICES: Record<string, Price> = {
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  // Possible server-side fallback models.
  "claude-opus-5": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  "claude-sonnet-5": { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 },
  "claude-opus-4-8": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
};

/** Unknown model (should not happen): charge the most expensive rate so the ceiling stays safe. */
const UNKNOWN: Price = { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 };

export function isAllowedModel(m: unknown): m is ModelId {
  return typeof m === "string" && Object.hasOwn(ALLOWED_MODELS, m);
}

export function priceOf(model: string): Price {
  return PRICES[model] ?? UNKNOWN;
}

export type TokenUsage = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
};

/** Cost in micro-USD, rounded up. USD per million tokens = micro-USD per token. */
export function costMicroUsd(model: string, u: TokenUsage): number {
  const p = priceOf(model);
  const exact =
    u.inputTokens * p.input + u.outputTokens * p.output + u.cacheReadTokens * p.cacheRead + u.cacheWriteTokens * p.cacheWrite;
  return Math.ceil(exact - 1e-9);
}

/**
 * The amount held against the daily ceiling before a call: the prompt
 * (estimated at 3 characters per token, generous for English) plus the full
 * output allowance.
 */
export function reservationMicroUsd(model: string, promptChars: number, maxTokens: number): number {
  const p = priceOf(model);
  const inputTokens = Math.ceil(promptChars / 3) + 500;
  return Math.min(2_000_000, Math.ceil(inputTokens * p.input * 1.25 + maxTokens * p.output));
}

export function formatMicroUsd(micro: number): string {
  const usd = micro / 1_000_000;
  return usd < 0.01 && usd > 0 ? "<$0.01" : `$${usd.toFixed(2)}`;
}
