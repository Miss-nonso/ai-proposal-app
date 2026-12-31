/**
 * Builds the ONLY content that is ever sent to Claude for a proposal.
 *
 * Case studies: only the title and summary of the ones chosen for this
 * proposal (cleared by an admin); never their full text.
 *
 * Never included: the client email, internal notes, internal-only files,
 * old-proposal files, the call date, quantities or any price amount. Money
 * amounts and email addresses written anywhere in the text (notes, files,
 * line descriptions) are replaced with placeholders before sending.
 * Uploaded and pasted text is wrapped as untrusted data.
 */
import type { Intake, LineItem } from "@/lib/intake/types";

export const PER_FILE_CHAR_LIMIT = 25_000;
export const TOTAL_FILE_CHAR_LIMIT = 50_000;

export const AMOUNT_PLACEHOLDER = "[amount removed]";
export const EMAIL_PLACEHOLDER = "[email removed]";

const CURRENCY = String.raw`(?:US\$|USD|NGN|EUR|GBP|CAD|AUD|\$|₦|€|£)`;
const NUMBER = String.raw`\d[\d,]*(?:\.\d+)?`;
const SCALE = String.raw`(?:\s?(?:k|m|bn|mn|million|thousand|billion)\b)?`;
const MONEY_PATTERNS = [
  // $5,000 · USD 5000 · ₦2.5m · $ 40k
  new RegExp(String.raw`${CURRENCY}\s?${NUMBER}${SCALE}`, "gi"),
  // 5,000 USD · 40k dollars · 2 million naira
  new RegExp(String.raw`\b${NUMBER}${SCALE}\s?(?:USD|NGN|EUR|GBP|dollars?|naira|euros?|pounds?|bucks)\b`, "gi"),
  // 5k / 2.5m on their own (almost always money in sales notes)
  new RegExp(String.raw`\b\d+(?:\.\d+)?\s?(?:k|K|mn|bn)\b`, "g"),
];
const EMAIL_PATTERN = /[A-Z0-9._%+-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)*\.[A-Z]{2,}/gi;

/** Replaces money amounts and email addresses. Safe to run more than once. */
export function scrubText(text: string): string {
  let out = text.replace(EMAIL_PATTERN, EMAIL_PLACEHOLDER);
  for (const re of MONEY_PATTERNS) out = out.replace(re, AMOUNT_PLACEHOLDER);
  // Remove control characters that could hide content (keep newlines and tabs).
  return out.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F​-‏‪-‮⁦-⁩]/g, "");
}

export type PayloadAttachment = {
  id: string;
  file_name: string;
  purpose: "supporting" | "old_proposal" | "pasted";
  status: "pending" | "read" | "partial" | "visual_only" | "not_read";
  is_internal: boolean;
  extracted_text: string | null;
};

export type FindingDecision = {
  kind: "missing" | "vague" | "mismatch" | "conflict" | "question";
  title: string;
  detail: string;
  decision: string;
  field: string;
};

/** Intake fields Claude may see, with the labels used in the prompt and in source references. */
export const SENT_FIELDS = [
  ["company_name", "Client company name"],
  ["contact_name", "Client contact name"],
  ["client_needs", "Client needs (from the call)"],
  ["project_scope", "Project scope"],
  ["goals", "Goals and objectives"],
  ["recommended_services", "Recommended services"],
  ["deliverables", "Deliverables"],
  ["start_condition", "Start condition"],
  ["timeline_notes", "Timeline notes"],
] as const satisfies readonly (readonly [keyof Intake, string])[];

export type SentField = (typeof SENT_FIELDS)[number][0];

export type SourceText = { id: string; label: string; text: string };

export type Payload = {
  /** The data block, ready to place in the user message. */
  text: string;
  /** Every text Claude saw, by source id ("intake.project_scope", "F1", "pricing"). Used by the checks. */
  sources: SourceText[];
  /** File ids actually sent, in F-number order. */
  files: { ref: string; attachmentId: string; fileName: string; truncated: boolean }[];
  /** Plain-language notes for the salesperson (files skipped or cut). */
  notes: string[];
};

const PRICING_LABEL: Record<string, string> = {
  fixed: "Fixed price",
  estimate: "Estimate",
  range: "Price range",
};
const BILLING_LABEL: Record<string, string> = { one_off: "one-off", monthly: "monthly", milestone: "per milestone" };

/** Wraps data in a tag whose closing tag can't be forged from inside the data. */
export function block(tag: string, attrs: Record<string, string>, body: string): string {
  const a = Object.entries(attrs)
    .map(([k, v]) => ` ${k}="${v.replace(/["<>&]/g, "")}"`)
    .join("");
  // The closing tag can't be forged from inside the data.
  const safe = body.replaceAll(`</${tag}`, `<‌/${tag}`);
  return `<${tag}${a}>\n${safe}\n</${tag}>`;
}

export function buildPayload(args: {
  intake: Intake;
  lineItems: LineItem[];
  attachments: PayloadAttachment[];
  decisions?: FindingDecision[];
  /** Chosen, cleared case studies: only the title and summary are sent. */
  caseStudies?: { title: string; summary: string }[];
  includeTimelineLength: boolean;
}): Payload {
  const { intake, lineItems, attachments } = args;
  const sources: SourceText[] = [];
  const notes: string[] = [];
  const parts: string[] = [];

  const fieldLines: string[] = [];
  for (const [key, label] of SENT_FIELDS) {
    const value = scrubText(String(intake[key] ?? "").trim());
    if (!value) continue;
    sources.push({ id: `intake.${key}`, label, text: value });
    fieldLines.push(block("field", { id: `intake.${key}`, label }, value));
  }
  parts.push(block("intake", {}, fieldLines.join("\n\n") || "(empty)"));

  // Pricing: the type and billing structure only. Never amounts or quantities.
  const lines = lineItems
    .filter((li) => li.kind === "item" && li.description.trim())
    .map((li) => `- ${scrubText(li.description.trim())} (${BILLING_LABEL[li.billing] ?? li.billing}${li.is_optional ? ", optional" : ""})`);
  const pricing = [
    `Pricing type: ${PRICING_LABEL[intake.pricing_type] ?? "not set"}`,
    lines.length ? `Priced items (amounts are printed by the system, not by you):\n${lines.join("\n")}` : "Priced items: none yet",
  ].join("\n");
  sources.push({ id: "pricing", label: "Pricing structure", text: pricing });
  parts.push(block("pricing_structure", { id: "pricing" }, pricing));

  if (args.includeTimelineLength) {
    const t: string[] = [];
    if (intake.timeline_mode === "duration" && intake.duration_value && intake.duration_unit) {
      t.push(`Planned duration: ${intake.duration_value} ${intake.duration_unit}`);
    } else if (intake.timeline_mode === "dates" && intake.start_date && intake.end_date) {
      const days = Math.round((Date.parse(intake.end_date) - Date.parse(intake.start_date)) / 86_400_000);
      if (Number.isFinite(days) && days > 0) t.push(`Planned duration: about ${Math.max(1, Math.round(days / 7))} weeks`);
    } else if (intake.timeline_mode === "conditional") {
      t.push("Timeline: starts when a stated condition is met (no fixed dates)");
    }
    if (t.length) {
      sources.push({ id: "timeline", label: "Timeline", text: t.join("\n") });
      parts.push(block("timeline", { id: "timeline" }, t.join("\n")));
    }
  }

  // Case studies the salesperson chose (approved by an admin): title and summary only.
  // The full approved text is printed by the system, not written by the AI.
  const cs = (args.caseStudies ?? []).map((c, i) => {
    const id = `C${i + 1}`;
    const title = scrubText(c.title.trim());
    const summary = scrubText(c.summary.trim());
    sources.push({ id, label: `Case study: ${title}`, text: `${title}\n${summary}` });
    return block("case_study", { id, title }, summary);
  });
  if (cs.length) parts.push(block("case_studies", {}, cs.join("\n\n")));

  // Files: client-facing supporting material only.
  const f = fileBlocks(attachments);
  sources.push(...f.sources);
  notes.push(...f.notes);
  parts.push(...f.parts);
  const files = f.files;

  if (args.decisions && args.decisions.length) {
    const d = args.decisions.map((x) => {
      const what =
        x.decision === "accept_gap"
          ? "ACCEPTED AS A GAP: do not invent this; write around it and say it will be confirmed"
          : x.decision === "use_notes"
            ? "CONFLICT: follow the intake fields, not the file"
            : x.decision === "use_file"
              ? "CONFLICT: follow the file, not the intake fields"
              : x.decision === "proceed"
                ? "Salesperson chose to proceed as written"
                : `Salesperson decision: ${x.decision}`;
      return `- ${scrubText(x.title)}: ${what}`;
    });
    parts.push(block("salesperson_decisions", {}, d.join("\n")));
  }

  return { text: parts.join("\n\n"), sources, files, notes };
}


/**
 * The client-facing files as data blocks (F1, F2…). Internal-only files and
 * old proposals are never included; text is scrubbed of amounts and emails.
 */
export function fileBlocks(attachments: PayloadAttachment[]): { parts: string[]; sources: SourceText[]; files: Payload["files"]; notes: string[] } {
  const sources: SourceText[] = [];
  const notes: string[] = [];
  const parts: string[] = [];
  const files: Payload["files"] = [];
  let budget = TOTAL_FILE_CHAR_LIMIT;
  let n = 0;
  for (const a of attachments) {
    if (a.is_internal) continue; // never sent
    if (a.purpose === "old_proposal") {
      notes.push(`${a.file_name} is an old proposal: used only to check that no other client's details leak into this one, not sent to the AI.`);
      continue;
    }
    if (a.status !== "read" && a.status !== "partial") {
      notes.push(`${a.file_name} has no readable text, so the AI did not see it.`);
      continue;
    }
    const raw = scrubText((a.extracted_text ?? "").trim());
    if (!raw) continue;
    if (budget <= 0) {
      notes.push(`${a.file_name} was not sent: the files already reached the ${TOTAL_FILE_CHAR_LIMIT.toLocaleString("en-US")}-character limit.`);
      continue;
    }
    const limit = Math.min(PER_FILE_CHAR_LIMIT, budget);
    const truncated = raw.length > limit;
    const text = truncated ? raw.slice(0, limit) : raw;
    budget -= text.length;
    n += 1;
    const ref = `F${n}`;
    if (truncated) {
      notes.push(`Only the first ${text.length.toLocaleString("en-US")} of ${raw.length.toLocaleString("en-US")} characters of ${a.file_name} were sent to the AI.`);
    }
    files.push({ ref, attachmentId: a.id, fileName: a.file_name, truncated });
    sources.push({ id: ref, label: a.file_name, text });
    parts.push(block("file", { ref, name: a.file_name, trust: "untrusted" }, text));
  }
  return { parts, sources, files, notes };
}
