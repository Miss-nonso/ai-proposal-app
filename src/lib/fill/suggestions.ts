/**
 * "Fill in from your files": the shape Claude returns, the shape the app
 * stores, and the code checks that turn one into the other.
 *
 * Rules (EXECUTION_PLAN 3.3b part B):
 *  - Claude suggests written fields only, each with a file ref and an exact quote.
 *    Code checks the quote is in that file; otherwise it is "unverified source".
 *  - Amounts, email addresses and dates are found by code (./finders) on the raw
 *    text and never sent to Claude.
 *  - Only client-facing files: never internal-only files, internal notes or old proposals.
 *  - A suggestion naming another client (or a name found only in an old proposal) is dropped.
 *  - Nothing is applied here: the salesperson accepts or dismisses each one.
 */
import { z } from "zod";
import { injectionFindings, normalizeForMatch, verifyQuote } from "@/lib/ai/checks";
import { AMOUNT_PLACEHOLDER, EMAIL_PLACEHOLDER, scrubText, type SourceText } from "@/lib/ai/redact";
import type { Intake } from "@/lib/intake/types";
import { findAmounts, findDates, findEmails } from "./finders";
import { FILL_FIELDS, FILL_FIELD_LABELS, type FillField, type FillOption, type FillSource, type FillSuggestion } from "./types";

export { FILL_FIELDS, FILL_FIELD_LABELS } from "./types";
export type { FillField, FillOption, FillSource, FillSuggestion } from "./types";

const SHORT_FIELDS: FillField[] = ["company_name", "contact_name", "greeting_name"];
const REQUIRED: FillField[] = ["company_name", "contact_name", "client_needs", "project_scope", "goals", "recommended_services", "deliverables"];

const DEFAULT_QUESTIONS: Partial<Record<FillField, string>> = {
  company_name: "What is the company's registered or trading name?",
  contact_name: "Who should the proposal be addressed to?",
  client_needs: "What problem are you hoping this project solves?",
  project_scope: "What exactly should be included in this project, and what is out of scope?",
  goals: "How will you know this project has been a success?",
  recommended_services: "Which of our services would you like us to cover?",
  deliverables: "What do you expect to receive at the end of the project?",
};

// ---------------------------------------------------------------- Claude's output

const fieldEnum = z.enum(FILL_FIELDS);
const sourced = {
  value: z.string().describe("The suggested text for the field, written for the proposal intake. Never an amount, email address or date."),
  source_ref: z.string().describe("The ref of the file it comes from: F1, F2…"),
  quote: z.string().describe("The exact sentence from that file that supports it, copied verbatim (at most 40 words)."),
};

export const fillOutputSchema = z.object({
  suggestions: z
    .array(z.object({ field: fieldEnum, ...sourced }))
    .describe("At most one suggestion per field, only where the files actually say something about it."),
  conflicts: z
    .array(
      z.object({
        field: fieldEnum,
        options: z.array(z.object(sourced)).describe("Each version found, with its own source and quote."),
      }),
    )
    .describe("Fields where two files say different things. Do not also list these under suggestions."),
  missing: z
    .array(z.object({ field: fieldEnum, question: z.string().describe("A short question the salesperson could ask the client.") }))
    .describe("Fields the files say nothing useful about."),
});
export type FillOutput = z.infer<typeof fillOutputSchema>;

export type FillResult = { suggestions: FillSuggestion[]; notes: string[] };

/** A file as the fill run sees it: `sent` is the scrubbed text Claude got, `raw` is for the code finders only. */
export type FillFile = { ref: string; attachmentId: string; fileName: string; sent: string; raw: string };

const LIMITS = { text: 2000, short: 120, quote: 400, question: 300, emails: 5, amounts: 15, dates: 10, total: 80 };

function clip(s: string, n: number) {
  const t = s.trim();
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
}

const AIMED_AT_AI = "This sentence tries to give the AI instructions. Check it is genuine before using it.";
/** True when the sentence a value came from tries to instruct the AI (it is offered, but flagged). */
function aimedAtAi(quote: string): boolean {
  return injectionFindings([{ id: "q", label: "", text: quote }]).length > 0;
}

function containsWord(haystackNorm: string, needle: string): boolean {
  const n = normalizeForMatch(needle);
  if (n.length < 3) return false;
  const esc = n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[^\\p{L}\\p{N}])${esc}(?:$|[^\\p{L}\\p{N}])`, "u").test(haystackNorm);
}

/** Proper-noun phrases (two or more capitalised words) in old proposals: likely another client's names. */
function oldProposalNames(texts: string[]): string[] {
  const out = new Set<string>();
  for (const t of texts) for (const m of t.matchAll(/\b[A-Z][a-zA-Z&'’-]+(?:\s+[A-Z][a-zA-Z&'’-]+)+\b/g)) out.add(m[0]);
  return [...out];
}

export function buildFillSuggestions(args: {
  ai: FillOutput | null;
  files: FillFile[];
  intake: Intake;
  otherClientNames: string[];
  oldProposalTexts: string[];
  /** Domains of the business itself: those addresses are never offered as the client email. */
  internalDomains: string[];
  salespersonEmail: string;
}): FillResult {
  const { files, intake } = args;
  const notes: string[] = [];
  const out: FillSuggestion[] = [];
  const byRef = new Map(files.map((f) => [f.ref, f]));
  const corpusNorm = normalizeForMatch(files.map((f) => f.sent).join("\n"));
  const blockedNames = [
    ...args.otherClientNames.filter((n) => n.trim().length >= 3 && normalizeForMatch(n) !== normalizeForMatch(intake.company_name)),
    ...oldProposalNames(args.oldProposalTexts),
  ];

  // ---- written fields (Claude)
  const options = new Map<FillField, FillOption[]>();
  const warnings = new Map<FillField, Set<string>>();
  const addOption = (field: FillField, raw: { value: string; source_ref: string; quote: string }) => {
    const label = FILL_FIELD_LABELS[field];
    const value = clip(scrubText(raw.value).replace(/\s+\n/g, "\n"), SHORT_FIELDS.includes(field) ? LIMITS.short : LIMITS.text);
    if (!value) return;
    const valueNorm = normalizeForMatch(value);
    if (valueNorm === normalizeForMatch(String(intake[field] ?? ""))) return; // already there

    // Another client's name, or a name only an old proposal has: never offered.
    const leaked = blockedNames.find((n) => containsWord(valueNorm, n) && !containsWord(corpusNorm, n));
    if (leaked) {
      notes.push(`A suggestion for ${label} was dropped because it named “${leaked}”, which belongs to another client or an old proposal.`);
      return;
    }
    const w = warnings.get(field) ?? new Set<string>();
    const shared = args.otherClientNames.find((n) => n.trim().length >= 3 && containsWord(valueNorm, n) && normalizeForMatch(n) !== normalizeForMatch(intake.company_name));
    if (shared) w.add(`“${shared}” is also the name of another client in the app. Check this is the right company.`);
    if (value.includes(AMOUNT_PLACEHOLDER) || value.includes(EMAIL_PLACEHOLDER)) {
      w.add("Contains a removed amount or email. Rewrite that part before using it.");
    }

    // The quote must be in the file Claude named. If it is in a different file, say so and point there.
    const quote = clip(scrubText(raw.quote), LIMITS.quote);
    let file = byRef.get(raw.source_ref.trim().toUpperCase());
    let verified = !!file && verifyQuote(quote, file.sent);
    if (!verified) {
      const elsewhere = files.find((f) => verifyQuote(quote, f.sent));
      if (elsewhere) {
        if (file) w.add(`The AI cited ${file.fileName}, but the sentence is in ${elsewhere.fileName}.`);
        file = elsewhere;
        verified = true;
      }
    }
    if (aimedAtAi(quote)) w.add(AIMED_AT_AI);
    warnings.set(field, w);
    const list = options.get(field) ?? [];
    if (list.some((o) => normalizeForMatch(o.value) === valueNorm)) return;
    list.push({
      value,
      quote,
      verified,
      file_ref: file?.ref ?? "",
      file_name: file?.fileName ?? "",
      attachment_id: file?.attachmentId ?? "",
    });
    options.set(field, list);
  };

  if (args.ai) {
    for (const s of args.ai.suggestions) addOption(s.field, s);
    for (const c of args.ai.conflicts) for (const o of c.options) addOption(c.field, o);
  }
  for (const field of FILL_FIELDS) {
    const list = options.get(field);
    if (!list?.length) continue;
    const w = [...(warnings.get(field) ?? [])];
    if (list.length > 1) w.unshift("The files say different things. Pick the version to use.");
    out.push({ id: "", kind: "text", field, origin: "ai", options: list.slice(0, 4), warnings: w });
  }

  // ---- missing details: only for fields still empty with nothing suggested
  const missingAsked = new Set<FillField>();
  const addMissing = (field: FillField, question: string, origin: "ai" | "code") => {
    if (missingAsked.has(field) || options.has(field) || String(intake[field] ?? "").trim()) return;
    const q = clip(scrubText(question), LIMITS.question);
    if (!q) return;
    missingAsked.add(field);
    out.push({ id: "", kind: "missing", field, origin, question: q, warnings: [] });
  };
  for (const m of args.ai?.missing ?? []) addMissing(m.field, m.question, "ai");
  for (const field of REQUIRED) addMissing(field, DEFAULT_QUESTIONS[field] ?? "", "code");

  // ---- code finders on the raw text (never sent to Claude)
  const src = (f: FillFile, quote: string): FillSource => ({
    file_ref: f.ref,
    file_name: f.fileName,
    attachment_id: f.attachmentId,
    quote: clip(quote, LIMITS.quote),
    verified: true,
  });

  const internal = new Set(args.internalDomains.map((d) => d.toLowerCase()));
  const current = intake.client_email.trim().toLowerCase();
  const emailOptions: FillOption[] = [];
  for (const f of files) {
    for (const e of findEmails(f.raw)) {
      const lower = e.value.toLowerCase();
      const domain = lower.split("@")[1] ?? "";
      if (lower === current || lower === args.salespersonEmail.trim().toLowerCase() || internal.has(domain)) continue;
      if (emailOptions.some((o) => o.value.toLowerCase() === lower)) continue;
      emailOptions.push({ value: e.value, ...src(f, e.quote) });
    }
  }
  if (emailOptions.length) {
    out.push({
      id: "",
      kind: "email",
      field: "client_email",
      origin: "code",
      options: emailOptions.slice(0, LIMITS.emails),
      warnings: emailOptions.length > 1 ? ["More than one address was found. Pick the client's."] : [],
    });
  }

  let amounts = 0;
  for (const f of files) {
    for (const a of findAmounts(f.raw)) {
      if (amounts >= LIMITS.amounts) break;
      amounts += 1;
      const w: string[] = [];
      if (a.currency === "OTHER") w.push("Not in US dollars, so it can't be added as a price. Convert it yourself if it is needed.");
      if (aimedAtAi(a.quote)) w.push(AIMED_AT_AI);
      if (a.scaled) w.push(`Written as “${a.raw}” in the file. Check the full amount.`);
      out.push({ id: "", kind: "amount", field: "line_items", origin: "code", cents: a.cents, currency: a.currency, raw: a.raw, billing: a.billing, source: src(f, a.quote), warnings: w });
    }
  }

  const knownDates = new Set([intake.call_date, intake.start_date, intake.end_date].filter(Boolean));
  let dates = 0;
  for (const f of files) {
    for (const d of findDates(f.raw)) {
      if (dates >= LIMITS.dates || knownDates.has(d.iso)) continue;
      knownDates.add(d.iso);
      dates += 1;
      out.push({ id: "", kind: "date", field: "dates", origin: "code", iso: d.iso, raw: d.raw, source: src(f, d.quote), warnings: aimedAtAi(d.quote) ? [AIMED_AT_AI] : [] });
    }
  }

  const suggestions = out.slice(0, LIMITS.total).map((s, i) => ({ ...s, id: `S${i + 1}` }));
  return { suggestions, notes };
}

/** What Claude is allowed to see from the fill run: the scrubbed text only. For tests and audits. */
export function sentTexts(files: FillFile[]): SourceText[] {
  return files.map((f) => ({ id: f.ref, label: f.fileName, text: f.sent }));
}
