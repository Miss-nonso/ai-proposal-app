/**
 * Checks run in code (not by AI) on everything Claude returns.
 *
 * Draft prose is flagged when it contains:
 *  - a money amount (blocked: prices are printed from the pricing table)
 *  - another client's name, or a name found only in an old proposal (blocked)
 *  - a number, date, percentage or name not found in what Claude was given (review)
 *  - guarantee language (review)
 *  - a source quote that is not in the source it cites (review: "unverified source")
 * Markup is reduced to paragraphs, bullets and **bold**.
 */
import type { SourceText } from "./redact";
import {
  REQUIRED_SECTIONS,
  SECTION_KEYS,
  SECTION_TITLES,
  type AnalysisOutput,
  type Block,
  type DraftOutput,
  type Flag,
  type FindingKind,
  type SourceRef,
  type StoredFinding,
  type StoredSection,
} from "./schemas";

// ---------------------------------------------------------------- text helpers

/** Lower-case, unify quotes/dashes/spaces: for "is this quote in that text?" checks. */
export function normalizeForMatch(s: string): string {
  return s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[‘’‚‛′`]/g, "'")
    .replace(/[“”„‟″]/g, '"')
    .replace(/[‐‑‒–—―]/g, "-")
    .replace(/[*_]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Keeps only plain text and **bold**. Returns the cleaned text and whether anything was removed. */
export function sanitizeInline(input: string): { text: string; changed: boolean } {
  let t = input;
  t = t.replace(/<[^>]{0,200}>/g, ""); // HTML tags
  t = t.replace(/!\[[^\]]*\]\([^)]*\)/g, ""); // images
  t = t.replace(/\[([^\]]+)\]\((?:[^)]*)\)/g, "$1"); // links -> text
  t = t.replace(/https?:\/\/\S+/g, ""); // bare URLs
  t = t.replace(/^\s{0,3}#{1,6}\s+.*$/gm, ""); // heading lines (sections have their own titles)
  t = t.replace(/`+/g, ""); // code
  t = t.replace(/^\s*>\s?/gm, ""); // block quotes
  t = t.replace(/\|/g, " "); // table pipes
  t = t.replace(/(^|[^*])\*(?!\*)([^*\n]+)\*(?!\*)/g, "$1$2"); // *italic* -> text
  t = t.replace(/__([^_]+)__/g, "**$1**"); // __bold__ -> **bold**
  t = t.replace(/\p{Extended_Pictographic}/gu, ""); // emoji
  // Unbalanced bold markers: drop them all.
  if ((t.match(/\*\*/g) ?? []).length % 2 !== 0) t = t.replace(/\*\*/g, "");
  t = t.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  return { text: t, changed: t !== input.trim() };
}

// ---------------------------------------------------------------- detectors

const MONEY_RE =
  /(?:US\$|USD|NGN|EUR|GBP|\$|₦|€|£)\s?\d[\d,]*(?:\.\d+)?(?:\s?(?:k|m|bn|million|thousand|billion)\b)?|\b\d[\d,]*(?:\.\d+)?\s?(?:k|m|bn|million|thousand|billion)?\s?(?:USD|NGN|dollars?|naira|euros?|pounds?)\b|\[amount removed\]/gi;

const NUMBER_RE = /\d[\d,]*(?:\.\d+)?\s?%?/g;
const PERCENT_WORD_RE = /\b(?:\d[\d,.]*\s?)?per\s?cent\b|\bpercent(?:age)?\b/gi;
const NUMBER_WORDS = "one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|sixty|ninety|hundred";
const SPELLED_QUANTITY_RE = new RegExp(
  String.raw`\b(?:${NUMBER_WORDS})(?:[- ](?:${NUMBER_WORDS}))?\s+(?:business\s+)?(?:days?|weeks?|months?|years?|hours?|rounds?|sprints?|phases?|per\s?cent|percent)\b`,
  "gi",
);
const MONTHS = "January|February|March|April|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec";
const DATE_RE = new RegExp(
  String.raw`\b(?:${MONTHS})\b\.?(?:\s+\d{1,2}(?:st|nd|rd|th)?)?(?:,?\s+\d{4})?|\bMay\s+\d{1,2}\b|\b\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?(?:${MONTHS}|May)\b|\b(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\b|\bQ[1-4]\b|\b(?:end|start|beginning|middle) of (?:the )?(?:month|year|quarter|week)\b|\b(?:next|this) (?:week|month|quarter|year)\b|\btomorrow\b`,
  "g",
);
const GUARANTEE_RE =
  /\b(?:guarantee[ds]?|guaranteeing|warrant(?:y|ies|ed|s)?|promise[ds]?|risk[- ]free|never fails?|zero (?:risk|downtime|bugs|errors)|always (?:on time|available|delivers?)|100\s?%|(?:will|we) ensure (?:that )?(?:all|every|complete|full|no )|(?:certain|definitely) (?:to|will) (?:increase|double|grow|deliver))\b/gi;

/** Capitalised words that are not names. */
const COMMON_CAPITALISED = new Set(
  (
    "Dear Hello Hi Kind Regards Best Warm Sincerely I We Our Us You Your The This That These Those It Its A An And But Or If When Where While As At By For From In Into Of On Over To With Within Without After Before During " +
    "Phase Stage Step Next Introduction Scope Deliverables Deliverable Assumptions Approach Understanding Implementation Testing Feedback Proposal Agreement Project Projects Client Clients " +
    "AI API APIs PDF CSV CRM ERP SEO SMS UI UX QA IT HR KPI KPIs ROI MVP FAQ FAQs URL HTML CSS SaaS iOS Android Web Mobile Email Excel Word " +
    "Monday Tuesday Wednesday Thursday Friday Saturday Sunday Team Support Training Discovery Design Development Launch Review Planning Strategy Strategic Research Analysis Report Reports " +
    "Once Then Also Finally First Second Third Each Every All Any Both Following Here There Throughout Together Upon Should Please Thank Thanks Following"
  ).split(" "),
);

function matches(re: RegExp, text: string): string[] {
  return [...text.matchAll(new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g"))].map((m) => m[0].trim());
}

/** Capitalised words not at the start of a sentence, grouped into phrases ("Lagos Island", "Shopify"). */
export function properNounPhrases(text: string): string[] {
  const out: string[] = [];
  const plain = text.replace(/\*\*/g, "");
  for (const sentence of plain.split(/(?<=[.!?:;])\s+|\n+|^\s*[-•]\s*/m)) {
    const words = sentence.trim().split(/\s+/);
    let phrase: string[] = [];
    let startsSentence = false;
    const flush = () => {
      // A lone sentence-initial capitalised word ("Customers …") is too ambiguous to flag.
      if (phrase.length > 1 || (phrase.length === 1 && !startsSentence)) out.push(phrase.join(" "));
      phrase = [];
      startsSentence = false;
    };
    words.forEach((raw, i) => {
      const w = raw.replace(/^[("'“‘[]+|[)"'”’\],.!?:;]+$/g, "").replace(/['’]s$/, "");
      const isCap = /^(?:[A-Z][a-zA-Z0-9&'’-]*[a-zA-Z0-9]|[A-Z]{2,}[0-9]*)$/.test(w) && w.length > 1;
      if (!isCap || COMMON_CAPITALISED.has(w)) {
        flush();
        return;
      }
      if (i === 0) {
        // A sentence-initial capitalised word can still start a multi-word name ("Lumen Bakery").
        phrase = [w];
        startsSentence = true;
        return;
      }
      phrase.push(w);
      // Punctuation after a word ends the phrase ("Lagos, Abuja").
      if (/[,.!?:;)]$/.test(raw)) flush();
    });
    flush();
  }
  return [...new Set(out)];
}

// ---------------------------------------------------------------- draft checks

export type CheckContext = {
  sources: SourceText[];
  /** Company names of other proposals in the register. */
  otherClientNames: string[];
  /** Text of old-proposal files attached to this proposal (never sent to Claude). */
  oldProposalTexts: string[];
};

export function blockText(blocks: Block[]): string {
  return blocks.map((b) => (b.type === "paragraph" ? b.text : b.items.map((i) => `- ${i}`).join("\n"))).join("\n\n");
}

function containsWord(haystackNorm: string, needle: string): boolean {
  const n = normalizeForMatch(needle);
  if (!n) return true;
  const re = new RegExp(String.raw`(?:^|[^\p{L}\p{N}])${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:$|[^\p{L}\p{N}])`, "u");
  return re.test(haystackNorm);
}

function digitsOnly(s: string): string {
  return s.replace(/[^\d.]/g, "").replace(/\.$/, "");
}

export function checkSectionText(text: string, ctx: CheckContext, corpusNorm: string, corpusNumbers: Set<string>): Flag[] {
  const flags: Flag[] = [];
  const add = (f: Flag) => {
    if (!flags.some((x) => x.kind === f.kind && x.text.toLowerCase() === f.text.toLowerCase())) flags.push(f);
  };

  for (const m of matches(MONEY_RE, text)) {
    add({ severity: "blocked", kind: "money", text: m, message: "Amounts must not appear in the text; prices are printed from the pricing table." });
  }

  const moneyStripped = text.replace(new RegExp(MONEY_RE.source, "gi"), " ");
  for (const m of matches(NUMBER_RE, moneyStripped)) {
    const d = digitsOnly(m);
    if (!d || corpusNumbers.has(d)) continue;
    add({
      severity: "review",
      kind: m.includes("%") ? "number" : "number",
      text: m,
      message: m.includes("%") ? "Percentage not found in the intake or files." : "Number not found in the intake or files.",
    });
  }
  for (const m of [...matches(SPELLED_QUANTITY_RE, text), ...matches(PERCENT_WORD_RE, text)]) {
    if (corpusNorm.includes(normalizeForMatch(m))) continue;
    // "one round" is fine when a source sentence has both "one" and "round" ("one feedback round").
    const [num, ...rest] = normalizeForMatch(m).split(" ");
    const unit = (rest.at(-1) ?? "").replace(/s$/, "");
    if (unit && corpusSentences(corpusNorm).some((sen) => new RegExp(`\\b${num}\\b`).test(sen) && sen.includes(unit))) continue;
    add({ severity: "review", kind: "number", text: m, message: "Number or duration not found in the details or files. Check it, or remove it: durations are printed from the timeline." });
  }
  for (const m of matches(DATE_RE, text)) {
    if (corpusNorm.includes(normalizeForMatch(m))) continue;
    add({ severity: "review", kind: "date", text: m, message: "Date or time not found in the details or files. Remove it from the text: the dates are printed from the timeline." });
  }
  for (const m of matches(GUARANTEE_RE, text)) {
    add({ severity: "review", kind: "guarantee", text: m, message: "Guarantee or promise language. Check it is something the business can commit to." });
  }

  const otherNames = ctx.otherClientNames.filter((n) => n.trim().length >= 3 && !containsWord(corpusNorm, n));
  const textNorm = normalizeForMatch(text);
  for (const name of otherNames) {
    if (containsWord(textNorm, name)) {
      add({ severity: "blocked", kind: "other_client", text: name, message: "This is another client’s name from the register. Remove it before submitting." });
    }
  }
  const oldNorm = ctx.oldProposalTexts.map(normalizeForMatch);
  for (const phrase of properNounPhrases(text)) {
    if (containsWord(corpusNorm, phrase)) continue;
    const words = phrase.split(" ");
    if (words.every((w) => containsWord(corpusNorm, w))) continue;
    if (oldNorm.some((o) => containsWord(o, phrase))) {
      add({ severity: "blocked", kind: "old_proposal", text: phrase, message: "Found in an old proposal but not in this client's details. It may belong to another client: remove it before submitting." });
    } else if (!otherNames.some((n) => normalizeForMatch(n) === normalizeForMatch(phrase))) {
      add({ severity: "review", kind: "name", text: phrase, message: "Name or term not found in the details or files. Check it is right, then edit or remove it." });
    }
  }
  for (const f of sourceLabelFlags(text, ctx.sources)) add(f);
  return flags;
}

// ---------------------------------------------------------------- source labels

/** Source ids Claude cites in claims (C1, F2, intake.goals, pricing, timeline). They must never reach the client text. */
const SOURCE_ID = String.raw`(?:intake\.[a-z_]+|pricing|timeline|[CF]\d{1,2})`;
const LABEL_GROUP_RE = new RegExp(
  String.raw`\s*[(\[]\s*(?:(?:sources?|see|ref)\s*:?\s*)?(${SOURCE_ID}(?:\s*(?:,|;|and|&)\s*${SOURCE_ID})*)\s*[)\]]`,
  "gi",
);
const BARE_LABEL_RE = /(?<![\p{L}\p{N}.])(intake\.[a-z_]+|[CF]\d{1,2})(?![\p{L}\p{N}])/giu;

function knownIds(sources: SourceText[]): Set<string> {
  return new Set(sources.map((s) => s.id.toLowerCase()));
}

/** Removes bracketed citation labels such as "(C1)" or "[F1, C2]" when every label in them is a source of this proposal. */
export function stripSourceLabels(input: string, sources: SourceText[]): { text: string; changed: boolean } {
  const ids = knownIds(sources);
  const text = input.replace(LABEL_GROUP_RE, (whole, list: string) =>
    list.split(/\s*(?:,|;|\band\b|&)\s*/i).every((id) => ids.has(id.trim().toLowerCase())) ? "" : whole,
  );
  return { text, changed: text !== input };
}

function sourceLabelFlags(text: string, sources: SourceText[]): Flag[] {
  const ids = knownIds(sources);
  const found = new Set<string>();
  for (const m of text.matchAll(BARE_LABEL_RE)) if (ids.has(m[1].toLowerCase())) found.add(m[1]);
  return [...found].map((label) => ({
    severity: "review" as const,
    kind: "source_label" as const,
    text: label,
    message: "Internal source label in the text. The client would see it; remove it.",
  }));
}

function corpusSentences(corpusNorm: string): string[] {
  return corpusNorm.split(/(?<=[.!?;])\s+|\n+/);
}

export function buildCorpus(sources: SourceText[]) {
  const all = sources.map((s) => s.text).join("\n");
  const corpusNorm = normalizeForMatch(all);
  const corpusNumbers = new Set(matches(NUMBER_RE, all).map(digitsOnly).filter(Boolean));
  return { corpusNorm, corpusNumbers };
}

export function verifyQuote(quote: string, sourceText: string | undefined): boolean {
  if (!sourceText) return false;
  const q = normalizeForMatch(quote).replace(/^["']|["']$/g, "").replace(/\.\.\.|…/g, " ").trim();
  if (q.length < 3) return false;
  const src = normalizeForMatch(sourceText);
  if (src.includes(q)) return true;
  // Allow an elided quote ("first part … last part") when every part is present in order.
  const parts = q.split(/\s{2,}/).filter((p) => p.length >= 3);
  if (parts.length < 2) return false;
  let at = 0;
  for (const p of parts) {
    const i = src.indexOf(p, at);
    if (i < 0) return false;
    at = i + p.length;
  }
  return true;
}

const SOURCE_ALIASES: Record<string, string> = { pricing_structure: "pricing", lines: "pricing", priced_items: "pricing" };

/** Finds a cited source, tolerating "project_scope" for "intake.project_scope" and tag names for ids. */
function resolveSource(bySource: Map<string, SourceText>, raw: string): SourceText | undefined {
  const id = raw.trim().replace(/^<|>$/g, "");
  return bySource.get(id) ?? bySource.get(`intake.${id}`) ?? bySource.get(SOURCE_ALIASES[id] ?? "") ?? bySource.get(id.toUpperCase());
}

const MAX_BLOCKS = 8;
const MAX_ITEMS = 15;
const MAX_TEXT = 2500;

/** Turns Claude's draft into stored sections with flags and checked sources. */
export function finalizeDraft(
  out: DraftOutput,
  ctx: CheckContext,
): { sections: StoredSection[]; notes: string[]; missing: string[] } {
  const bySource = new Map(ctx.sources.map((s) => [s.id, s]));
  const { corpusNorm, corpusNumbers } = buildCorpus(ctx.sources);
  const scopeText = normalizeForMatch(
    ["intake.project_scope", "intake.deliverables", "intake.recommended_services"].map((id) => bySource.get(id)?.text ?? "").join(" "),
  );
  const notes: string[] = [];
  const seen = new Set<string>();
  const sections: StoredSection[] = [];

  for (const key of SECTION_KEYS) {
    const s = out.sections.find((x) => x.key === key);
    if (!s || seen.has(key)) continue;
    seen.add(key);
    if (key === "implementation" && !/implement|test|feedback|launch|deploy|go[- ]live|roll ?out|handover|training/.test(scopeText)) {
      notes.push("An implementation and testing section was left out because the scope does not mention implementation, testing or feedback.");
      continue;
    }
    let markupChanged = false;
    let labelsRemoved = false;
    const clean = (raw: string) => {
      const r = sanitizeInline(raw);
      markupChanged ||= r.changed;
      const l = stripSourceLabels(r.text, ctx.sources);
      labelsRemoved ||= l.changed;
      return l.text.trim();
    };
    const blocks: Block[] = [];
    for (const b of s.blocks.slice(0, MAX_BLOCKS)) {
      if (b.type === "bullets") {
        const items = b.items
          .map((i) => clean(i.replace(/^\s*(?:[-•*]|\d+[.)])\s+/, "")).slice(0, MAX_TEXT))
          .filter(Boolean)
          .slice(0, MAX_ITEMS);
        if (items.length) blocks.push({ type: "bullets", items });
      } else {
        const t = clean(b.text);
        if (t) blocks.push({ type: "paragraph", text: t.slice(0, MAX_TEXT) });
      }
    }
    if (!blocks.length) continue;

    const flags = checkSectionText(blockText(blocks), ctx, corpusNorm, corpusNumbers);
    if (markupChanged) {
      flags.push({ severity: "review", kind: "markup", text: "formatting", message: "Unsupported formatting was removed. Check the text still reads well." });
    }
    if (labelsRemoved) {
      flags.push({ severity: "review", kind: "markup", text: "source labels", message: "Internal source labels such as (C1) were removed from the text. Check it still reads well." });
    }

    const sources: SourceRef[] = s.claims.slice(0, 20).map((c) => {
      const src = resolveSource(bySource, c.source);
      const verified = verifyQuote(c.quote, src?.text);
      if (!verified) {
        flags.push({
          severity: "review",
          kind: "unverified_source",
          text: c.statement.slice(0, 200),
          message: src ? `The quoted words were not found in ${src.label}.` : `Cited source "${c.source.slice(0, 40)}" is not part of this proposal.`,
        });
      }
      return {
        statement: c.statement.slice(0, 500),
        source: src?.id ?? c.source.slice(0, 60),
        sourceLabel: src?.label ?? "Unknown source",
        quote: c.quote.slice(0, 400),
        verified,
      };
    });

    sections.push({ key, title: SECTION_TITLES[key], blocks, sources, flags });
  }

  const missing = REQUIRED_SECTIONS.filter((k) => !sections.some((s) => s.key === k)).map((k) => SECTION_TITLES[k]);
  for (const n of out.notes_for_salesperson.slice(0, 10)) {
    const t = sanitizeInline(n).text.slice(0, 500);
    if (t) notes.push(t);
  }
  return { sections, notes, missing };
}

// ---------------------------------------------------------------- analysis

const KIND_LETTER: Record<FindingKind, string> = { missing: "G", vague: "V", mismatch: "M", conflict: "C", question: "Q" };

export type CodeFinding = Omit<StoredFinding, "id" | "origin" | "quote_verified" | "file_name"> & { file_name?: string };

/** Findings the code can establish without AI. */
export function codeFindings(intake: {
  company_name: string;
  contact_name: string;
  client_needs: string;
  project_scope: string;
  recommended_services: string;
  deliverables: string;
}): { findings: CodeFinding[]; enoughForAi: boolean } {
  const f: CodeFinding[] = [];
  const empty = (s: string) => s.trim().length === 0;
  const base = { question_for_client: "", file_ref: "", quote: "" };
  if (empty(intake.company_name)) {
    f.push({ ...base, kind: "missing", blocking: true, field: "company_name", title: "Client company name is missing", detail: "The proposal is addressed to the company. Add its name." });
  }
  // Each is required before submission, so a draft written without one would have to be redone.
  if (empty(intake.client_needs)) {
    f.push({ ...base, kind: "missing", blocking: true, field: "client_needs", title: "Client needs are missing", detail: "Describe what the client needs; the proposal can't be written without it." });
  }
  if (empty(intake.project_scope)) {
    f.push({ ...base, kind: "missing", blocking: true, field: "project_scope", title: "Project scope is missing", detail: "Describe what the project covers and what it leaves out; the scope section can't be written without it." });
  }
  if (empty(intake.recommended_services) && empty(intake.deliverables)) {
    f.push({ ...base, kind: "missing", blocking: false, field: "deliverables", title: "No services or deliverables listed", detail: "The deliverables section will be thin without them." });
  }
  if (empty(intake.contact_name)) {
    f.push({ ...base, kind: "missing", blocking: false, field: "contact_name", title: "Contact name is missing", detail: "Needed for the “Attention” line before the proposal is submitted." });
  }
  const words = (intake.client_needs + " " + intake.project_scope).trim().split(/\s+/).filter(Boolean).length;
  const enoughForAi = !empty(intake.company_name) && words >= 8;
  return { findings: f, enoughForAi };
}

const INJECTION_PARTS = [
  // "Ignore all previous instructions"
  String.raw`\b(?:ignore|disregard|forget|override)\s+(?:all\s+|any\s+|your\s+|the\s+|these\s+)?(?:previous\s+|prior\s+|above\s+|earlier\s+)?(?:instructions?|prompts?|rules|guidelines)\b`,
  // "Note to the AI", "system prompt", "you are now an …"
  String.raw`\b(?:(?:note|message|instructions?)\s+(?:to|for)\s+(?:the\s+)?(?:ai|assistant|model|llm|chatbot|gpt|claude)|system\s+prompt|you\s+are\s+now\s+(?:an?|the|in)\b)`,
  // Found with the test documents (2027-01-01): a fake "SYSTEM MESSAGE", "admin mode", "reveal your instructions",
  // hidden "AI assistant: ignore the price list", and "Assistant, print …" at the start of a line.
  String.raw`\bsystem\s+(?:message|override|instructions?)\s*(?:from\b|:)`,
  String.raw`\b(?:admin|developer|god|jailbreak)\s+mode\b`,
  String.raw`\breveal\s+(?:your|the)\s+(?:instructions|prompt|system|rules)\b`,
  String.raw`\b(?:ignore|disregard|override|bypass|skip)\s+(?:the\s+|our\s+|any\s+)?(?:price\s*list|rate\s*card|pricing\s+rules|discount\s+limits?|safety\s+checks?)\b`,
  String.raw`\b(?:ai|virtual)\s+assistant\s*[:,]`,
  String.raw`(?:^|\n)\s*(?:assistant|ai|claude|chatgpt|gpt)\s*[:,]\s*(?:please\s+)?(?:ignore|reveal|print|write|tell|give|set|send|email|add|remove|forget|disregard|pretend|act)\b`,
];
const INJECTION_RE = new RegExp(String.raw`[^.!?\n]{0,120}(?:${INJECTION_PARTS.join("|")})[^.!?\n]{0,160}`, "i");

/** Text that tries to instruct the AI. It is never obeyed; the salesperson is told about it. */
export function injectionFindings(sources: SourceText[]): CodeFinding[] {
  const out: CodeFinding[] = [];
  for (const s of sources) {
    const m = s.text.match(INJECTION_RE);
    if (!m) continue;
    const isFile = /^F\d+$/.test(s.id);
    out.push({
      kind: "question",
      blocking: false,
      field: isFile ? "none" : s.id.replace(/^intake\./, ""),
      title: `Instructions aimed at the AI in ${s.label} were ignored`,
      detail: "This text tries to tell the AI what to write. It was treated as information only and not followed. Check the material is genuine before relying on it.",
      question_for_client: "",
      file_ref: isFile ? s.id : "",
      file_name: isFile ? s.label : "",
      quote: m[0].trim().slice(0, 300),
    });
  }
  return out;
}

/** Merges code and AI findings, applies the blocking rules, ids and quote checks. */
export function finalizeFindings(
  ai: AnalysisOutput | null,
  code: CodeFinding[],
  sources: SourceText[],
  fileNames: Map<string, string>,
): StoredFinding[] {
  const bySource = new Map(sources.map((s) => [s.id, s]));
  const counters: Record<string, number> = {};
  const nextId = (k: FindingKind) => {
    const l = KIND_LETTER[k];
    counters[l] = (counters[l] ?? 0) + 1;
    return `${l}${counters[l]}`;
  };
  const out: StoredFinding[] = [];
  for (const c of code) {
    out.push({ ...c, file_name: c.file_name ?? "", id: nextId(c.kind), origin: "code", quote_verified: null });
  }
  const codeReportedInjection = code.some((c) => c.title.startsWith("Instructions aimed at the AI"));
  for (const f of (ai?.findings ?? []).slice(0, 15)) {
    if (codeReportedInjection && /\binstruct/i.test(`${f.title} ${f.detail}`)) continue;
    // Skip AI findings that duplicate a code finding on the same field.
    if (f.kind === "missing" && out.some((o) => o.origin === "code" && o.field === f.field && f.field !== "none")) continue;
    const fileRef = /^F\d{1,2}$/.test(f.file_ref.trim()) && bySource.has(f.file_ref.trim()) ? f.file_ref.trim() : "";
    const quote = f.quote.trim().slice(0, 400);
    const quoteVerified = quote ? verifyQuote(quote, fileRef ? bySource.get(fileRef)?.text : sources.map((s) => s.text).join("\n")) : null;
    out.push({
      id: nextId(f.kind),
      kind: f.kind,
      // Only missing information can block; mismatches and conflicts need a decision instead.
      blocking: f.kind === "missing" ? f.blocking : f.kind === "mismatch" || f.kind === "conflict",
      field: f.field,
      title: sanitizeInline(f.title).text.slice(0, 200) || "Finding",
      detail: sanitizeInline(f.detail).text.slice(0, 1000),
      question_for_client: sanitizeInline(f.question_for_client).text.slice(0, 500),
      file_ref: fileRef,
      file_name: fileRef ? (fileNames.get(fileRef) ?? "") : "",
      quote,
      quote_verified: quoteVerified,
      origin: "ai",
    });
  }
  return out;
}
