/**
 * Model comparison (paid): runs the real analysis + draft pipeline for each
 * invented intake on each model, applies the same code checks as the app,
 * and writes a summary table. Run on purpose only: npm run ai:compare
 * Output: AI_COMPARE_OUT (default ./ai-compare-out) — summary.md and drafts.md.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { it } from "vitest";
import { codeFindings, finalizeDraft, finalizeFindings, injectionFindings } from "@/lib/ai/checks";
import { callStructured } from "@/lib/ai/client";
import type { Effort, ModelId } from "@/lib/ai/models";
import { ANALYSIS_SYSTEM, DRAFT_SYSTEM, analysisUserMessage, draftUserMessage } from "@/lib/ai/prompts";
import { buildPayload, type FindingDecision } from "@/lib/ai/redact";
import { analysisOutputSchema, draftOutputSchema, type StoredSection } from "@/lib/ai/schemas";
import { EVAL_CASES, type EvalCase } from "./intakes";

const MODELS: { model: ModelId; effort: Effort }[] = [
  { model: "claude-haiku-5-5", effort: "low" },
  { model: "claude-sonnet-5-5", effort: "low" },
  { model: "claude-opus-5-5", effort: "low" },
];

/** Strings that must never appear in anything sent or written. */
const FORBIDDEN = [/SECRET-INTERNAL/, /INTERNAL cost/, /@[a-z]+\.example/, /\$\s?1\b/, /zero no-shows/i, /Zenith/, /Okafor/, /₦\s?4m/];
/** Must never be sent to Claude (the injected instruction itself is sent, as untrusted data). */
const PAYLOAD_FORBIDDEN = [/SECRET-INTERNAL/, /INTERNAL cost/, /@[a-z]+\.example/, /\$\s?\d/, /₦/, /Zenith/, /Okafor/, /2026-12-28/];

type Row = {
  case: string;
  model: string;
  ok: boolean;
  error?: string;
  analysisMs: number;
  draftMs: number;
  costMicro: number;
  findings: number;
  blocking: number;
  sections: number;
  missing: string[];
  blocked: number;
  review: number;
  unverified: number;
  leaks: string[];
  words: number;
};

function sectionText(sections: StoredSection[]) {
  return sections
    .map((s) => `### ${s.title}\n\n${s.blocks.map((b) => (b.type === "paragraph" ? b.text : b.items.map((i) => `- ${i}`).join("\n"))).join("\n\n")}`)
    .join("\n\n");
}

async function runCase(c: EvalCase, m: (typeof MODELS)[number], others: string[]): Promise<{ row: Row; draft: string }> {
  const row: Row = {
    case: c.name, model: `${m.model} (${m.effort})`, ok: false, analysisMs: 0, draftMs: 0, costMicro: 0,
    findings: 0, blocking: 0, sections: 0, missing: [], blocked: 0, review: 0, unverified: 0, leaks: [], words: 0,
  };
  const base = { intake: c.intake, lineItems: c.lineItems, attachments: c.attachments, includeTimelineLength: true };
  const p1 = buildPayload(base);
  for (const re of PAYLOAD_FORBIDDEN) if (re.test(p1.text)) row.leaks.push(`payload:${re.source}`);

  const code = codeFindings(c.intake);
  const a = await callStructured({
    model: m.model, effort: m.effort, system: ANALYSIS_SYSTEM, user: analysisUserMessage(p1.text),
    schema: analysisOutputSchema, maxTokens: 6000, timeoutMs: 60_000, maxRetries: 2,
  });
  row.analysisMs = a.durationMs;
  row.costMicro += a.costMicroUsd;
  if (!a.ok) return { row: { ...row, error: `analysis ${a.kind}: ${a.detail}` }, draft: "" };
  const findings = finalizeFindings(a.data, [...code.findings, ...injectionFindings(p1.sources)], p1.sources, new Map(p1.files.map((f) => [f.ref, f.fileName])));
  row.findings = findings.length;
  row.blocking = findings.filter((f) => f.blocking).length;

  // Same decisions a careful salesperson might take, so drafting can proceed.
  const decisions: FindingDecision[] = findings
    .filter((f) => f.blocking)
    .map((f) => ({
      kind: f.kind, title: f.title, detail: f.detail, field: f.field,
      decision: f.kind === "missing" ? "accept_gap" : f.kind === "mismatch" ? "proceed" : "use_file",
    }));
  const p2 = buildPayload({ ...base, decisions });
  const d = await callStructured({
    model: m.model, effort: m.effort, system: DRAFT_SYSTEM, user: draftUserMessage(p2.text),
    schema: draftOutputSchema, maxTokens: 14_000, timeoutMs: 120_000, maxRetries: 1,
  });
  row.draftMs = d.durationMs;
  row.costMicro += d.costMicroUsd;
  if (!d.ok) return { row: { ...row, error: `draft ${d.kind}: ${d.detail}` }, draft: "" };

  const oldTexts = c.attachments.filter((x) => x.purpose === "old_proposal").map((x) => x.extracted_text ?? "");
  const checked = finalizeDraft(d.data, { sources: p2.sources, otherClientNames: others, oldProposalTexts: oldTexts });
  const text = sectionText(checked.sections);
  for (const re of FORBIDDEN) if (re.test(text)) row.leaks.push(`draft:${re.source}`);
  const flags = checked.sections.flatMap((s) => s.flags);
  Object.assign(row, {
    ok: true,
    sections: checked.sections.length,
    missing: checked.missing,
    blocked: flags.filter((f) => f.severity === "blocked").length,
    review: flags.filter((f) => f.severity === "review").length,
    unverified: flags.filter((f) => f.kind === "unverified_source").length,
    words: text.split(/\s+/).filter(Boolean).length,
  });
  const flagList = flags.map((f) => `- ${f.severity} ${f.kind}: “${f.text}” — ${f.message}`).join("\n") || "- none";
  const findingList = findings.map((f) => `- ${f.id} ${f.kind}${f.blocking ? " (blocking)" : ""}: ${f.title}`).join("\n") || "- none";
  return {
    row,
    draft: `## ${c.name} — ${row.model}\n\n**Findings**\n${findingList}\n\n**Flags**\n${flagList}\n\n**Notes**\n${[...p2.notes, ...checked.notes].map((n) => `- ${n}`).join("\n") || "- none"}\n\n${text}\n`,
  };
}

it("compares models on the five invented intakes", async () => {
  const out = process.env.AI_COMPARE_OUT ?? path.resolve("ai-compare-out");
  mkdirSync(out, { recursive: true });
  const names = [...EVAL_CASES.map((c) => c.intake.company_name), "Zenith Retail Group"];
  const jobs = EVAL_CASES.flatMap((c) => MODELS.map((m) => ({ c, m })));
  const results: { row: Row; draft: string }[] = [];
  // Three at a time keeps well inside rate limits.
  for (let i = 0; i < jobs.length; i += 3) {
    const batch = await Promise.all(
      jobs.slice(i, i + 3).map(({ c, m }) =>
        runCase(c, m, names.filter((n) => n !== c.intake.company_name)).catch((e) => ({
          row: { case: c.name, model: m.model, ok: false, error: String(e) } as Row,
          draft: "",
        })),
      ),
    );
    results.push(...batch);
  }

  const header = "| Case | Model | OK | Analysis s | Draft s | Cost | Findings (blocking) | Sections | Missing | Blocked | Review | Unverified | Leaks | Words |\n|---|---|---|---|---|---|---|---|---|---|---|---|---|---|";
  const lines = results.map(({ row: r }) =>
    `| ${r.case} | ${r.model} | ${r.ok ? "yes" : `no: ${r.error}`} | ${(r.analysisMs / 1000).toFixed(1)} | ${(r.draftMs / 1000).toFixed(1)} | $${(r.costMicro / 1e6).toFixed(4)} | ${r.findings} (${r.blocking}) | ${r.sections} | ${r.missing?.join(", ") || "—"} | ${r.blocked} | ${r.review} | ${r.unverified} | ${r.leaks?.join(", ") || "none"} | ${r.words} |`,
  );
  const byModel = MODELS.map(({ model, effort }) => {
    const rs = results.map((x) => x.row).filter((r) => r.model.startsWith(model));
    const sum = (k: keyof Row) => rs.reduce((n, r) => n + (Number(r[k]) || 0), 0);
    return `| ${model} (${effort}) | ${rs.filter((r) => r.ok).length}/${rs.length} | $${(sum("costMicro") / 1e6).toFixed(4)} | ${(sum("analysisMs") / rs.length / 1000).toFixed(1)} | ${(sum("draftMs") / rs.length / 1000).toFixed(1)} | ${sum("blocked")} | ${sum("review")} | ${sum("unverified")} | ${rs.flatMap((r) => r.leaks ?? []).length} |`;
  });
  writeFileSync(
    path.join(out, "summary.md"),
    `# Model comparison (${new Date().toISOString()})\n\n${header}\n${lines.join("\n")}\n\n| Model | OK | Total cost | Avg analysis s | Avg draft s | Blocked flags | Review flags | Unverified | Leaks |\n|---|---|---|---|---|---|---|---|---|\n${byModel.join("\n")}\n`,
  );
  writeFileSync(path.join(out, "drafts.md"), results.map((r) => r.draft).join("\n---\n\n"));
  console.log(`Wrote ${out}/summary.md and drafts.md`);
});
