import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { z } from "zod";
import { serverEnv } from "@/lib/env";
import { ALLOWED_MODELS, costMicroUsd, priceOf, type Effort, type ModelId, type TokenUsage } from "./models";

/**
 * One structured-output call to Claude. Never throws: returns either the
 * parsed result or an error kind the caller can show.
 *
 * Retries: the SDK retries connection errors, 408/409/429 and 5xx with
 * exponential back-off (maxRetries). Refusals, max_tokens cut-offs and
 * malformed output are not retried automatically (each attempt costs money);
 * the user can retry.
 */

export type AiErrorKind =
  | "not_configured"
  | "timeout"
  | "rate_limited"
  | "overloaded"
  | "network"
  | "auth"
  | "bad_request"
  | "refusal"
  | "max_tokens"
  | "malformed"
  | "unknown";

export type AiCallResult<T> = {
  servedModel: string;
  usage: TokenUsage;
  costMicroUsd: number;
  durationMs: number;
  stopReason: string | null;
} & ({ ok: true; data: T } | { ok: false; kind: AiErrorKind; detail: string });

export const AI_ERROR_MESSAGES: Record<AiErrorKind, string> = {
  not_configured: "The AI writing service isn’t set up yet. Nothing was changed. Ask your administrator to set it up.",
  timeout: "The AI took too long to answer. Nothing was changed. Try again in a minute.",
  rate_limited: "The AI service is busy right now. Nothing was changed. Wait a minute and try again.",
  overloaded: "The AI service is overloaded at the moment. Nothing was changed. Try again in a few minutes.",
  network: "Couldn’t reach the AI service. Nothing was changed. Check your internet connection and try again.",
  auth: "The AI service refused the app’s access key. Nothing was changed. Tell your administrator.",
  bad_request: "The AI service couldn’t handle this request. Nothing was changed. Tell your administrator, with the reference below.",
  refusal: "The AI declined to write this. Check the details and files for anything unusual (for example content unrelated to the client), remove it, then try again.",
  max_tokens: "The AI’s answer was too long and was cut off. Try again, or shorten the details or remove files that aren’t needed.",
  malformed: "The AI’s answer couldn’t be used. Nothing was changed. Try again.",
  unknown: "Something went wrong with the AI. Nothing was changed. Try again; if it keeps happening, tell your administrator with the reference below.",
};

let client: Anthropic | null = null;
function getClient(): Anthropic | null {
  const key = serverEnv().ANTHROPIC_API_KEY;
  if (!key) return null;
  client ??= new Anthropic({ apiKey: key });
  return client;
}

const ZERO: TokenUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };

function classify(err: unknown): { kind: AiErrorKind; detail: string } {
  const detail = err instanceof Error ? `${err.name}: ${err.message}`.slice(0, 500) : String(err).slice(0, 500);
  if (err instanceof Anthropic.APIConnectionTimeoutError) return { kind: "timeout", detail };
  if (err instanceof Anthropic.APIConnectionError) return { kind: "network", detail };
  if (err instanceof Anthropic.RateLimitError) return { kind: "rate_limited", detail };
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) return { kind: "auth", detail };
  if (err instanceof Anthropic.BadRequestError || err instanceof Anthropic.NotFoundError || err instanceof Anthropic.UnprocessableEntityError) {
    return { kind: "bad_request", detail };
  }
  if (err instanceof Anthropic.APIError) {
    if (err.status === 529 || err.status === 503) return { kind: "overloaded", detail };
    if (err.status === 408 || err.status === 504) return { kind: "timeout", detail };
    return { kind: "unknown", detail };
  }
  if (err instanceof Error && /abort|timed? ?out/i.test(err.message)) return { kind: "timeout", detail };
  return { kind: "unknown", detail };
}

export async function callStructured<S extends z.ZodType>(opts: {
  model: ModelId;
  effort: Effort;
  system: string;
  user: string;
  schema: S;
  maxTokens: number;
  timeoutMs: number;
  maxRetries: number;
}): Promise<AiCallResult<z.infer<S>>> {
  const started = Date.now();
  const anthropic = getClient();
  if (!anthropic) {
    return { ok: false, kind: "not_configured", detail: "ANTHROPIC_API_KEY is not set", servedModel: opts.model, usage: ZERO, costMicroUsd: 0, durationMs: 0, stopReason: null };
  }
  const format = zodOutputFormat(opts.schema);
  const fallback = ALLOWED_MODELS[opts.model].supportsFallback;

  let message: Anthropic.Beta.BetaMessage;
  try {
    const stream = anthropic.beta.messages.stream(
      {
        model: opts.model,
        max_tokens: opts.maxTokens,
        system: [{ type: "text", text: opts.system, cache_control: { type: "ephemeral" } }],
        messages: [{ role: "user", content: opts.user }],
        output_config: { effort: opts.effort, format: { type: "json_schema", schema: format.schema } },
        ...(fallback ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
      },
      { timeout: opts.timeoutMs, maxRetries: opts.maxRetries },
    );
    message = await stream.finalMessage();
  } catch (err) {
    const c = classify(err);
    return { ok: false, ...c, servedModel: opts.model, usage: ZERO, costMicroUsd: 0, durationMs: Date.now() - started, stopReason: null };
  }

  const usage: TokenUsage = {
    inputTokens: message.usage.input_tokens ?? 0,
    outputTokens: message.usage.output_tokens ?? 0,
    cacheReadTokens: message.usage.cache_read_input_tokens ?? 0,
    cacheWriteTokens: message.usage.cache_creation_input_tokens ?? 0,
  };
  const servedModel = message.model || opts.model;
  // If a fallback model served part of the turn, charge the higher of the two rates.
  const rateModel = priceOf(servedModel).output >= priceOf(opts.model).output ? servedModel : opts.model;
  const base = {
    servedModel,
    usage,
    costMicroUsd: costMicroUsd(rateModel, usage),
    durationMs: Date.now() - started,
    stopReason: message.stop_reason ?? null,
  };

  if (message.stop_reason === "refusal") {
    const cat = message.stop_details?.category ?? "unspecified";
    return { ...base, ok: false, kind: "refusal", detail: `refusal (${cat})` };
  }
  if (message.stop_reason === "max_tokens") {
    return { ...base, ok: false, kind: "max_tokens", detail: `output reached ${opts.maxTokens} tokens` };
  }
  const text = message.content
    .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
    .map((b) => b.text)
    .join("");
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ...base, ok: false, kind: "malformed", detail: `not JSON (${text.length} chars)` };
  }
  const parsed = opts.schema.safeParse(json);
  if (!parsed.success) {
    return { ...base, ok: false, kind: "malformed", detail: parsed.error.message.slice(0, 500) };
  }
  return { ...base, ok: true, data: parsed.data };
}
