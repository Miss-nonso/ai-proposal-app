import "server-only";
import type { PostgrestError } from "@supabase/supabase-js";
import { buildCorpus, blockText, checkSectionText, finalizeDraft } from "@/lib/ai/checks";
import { AI_ERROR_MESSAGES, callStructured } from "@/lib/ai/client";
import { reservationMicroUsd } from "@/lib/ai/models";
import { SECTION_SYSTEM, sectionUserMessage } from "@/lib/ai/prompts";
import { block, buildPayload, scrubText } from "@/lib/ai/redact";
import {
  fail,
  finishRun,
  loadCheckExtras,
  loadDecisions,
  loadInputs,
  loadSettings,
  rpcFailure,
  type AiActionResult,
  type UserClient,
} from "@/lib/ai/run";
import { SECTION_TITLES, sectionOutputSchema, type Block, type Flag, type SectionKey } from "@/lib/ai/schemas";
import { reportError } from "@/lib/errors";
import { computeBasis } from "./basis";
import { blocksToText, textToBlocks } from "./markup";

const SECTION_MAX_TOKENS = 4_000;
const SECTION_TIMEOUT_MS = 60_000;

type SectionRow = { key: SectionKey; title: string; blocks: Block[]; origin: "ai" | "edited"; revision: number; position: number };

const STALE_SECTION = "This section changed in another tab or by another action. Reload the page to see the latest version, then try again.";

function sectionRpcFailure(error: PostgrestError): AiActionResult | null {
  if (error.code === "PX409") {
    return { ok: false, stale: true, message: error.message.startsWith("stale:") ? STALE_SECTION : error.message };
  }
  if (error.code === "22023") return { ok: false, message: error.message };
  if (error.code === "42501") return { ok: false, message: "You can’t change this proposal (not yours, not editable now, or your access changed)." };
  return null;
}

async function loadSections(supabase: UserClient, draftId: string): Promise<SectionRow[]> {
  const { data, error } = await supabase
    .from("draft_sections")
    .select("key, title, blocks, origin, revision, position")
    .eq("draft_id", draftId)
    .order("position");
  if (error) throw error;
  return (data ?? []) as SectionRow[];
}

/** Code checks for text the salesperson wrote (the same checks as for AI text). */
async function checkEdited(proposalId: string, inputs: NonNullable<Awaited<ReturnType<typeof loadInputs>>>, blocks: Block[]): Promise<Flag[]> {
  const payload = buildPayload({ intake: inputs.intake, lineItems: inputs.lineItems, attachments: inputs.attachments, caseStudies: inputs.caseStudies, includeTimelineLength: true });
  const extras = await loadCheckExtras(proposalId, inputs.attachments);
  const { corpusNorm, corpusNumbers } = buildCorpus(payload.sources);
  return checkSectionText(blockText(blocks), { sources: payload.sources, ...extras }, corpusNorm, corpusNumbers);
}

// ---------------------------------------------------------------- edit by hand

export async function saveSectionEdit(
  supabase: UserClient,
  userId: string,
  args: { proposalId: string; draftId: string; key: SectionKey; expectedRevision: number; text: string },
): Promise<AiActionResult & { flags?: number }> {
  try {
    const parsed = textToBlocks(args.text);
    if (parsed.problems.length) return { ok: false, message: parsed.problems.join(" ") };
    const inputs = await loadInputs(supabase, args.proposalId);
    if (!inputs) return { ok: false, message: "Proposal not found. It may have been removed; go back to the Register." };

    const flags = await checkEdited(args.proposalId, inputs, parsed.blocks);
    if (parsed.changed) {
      flags.push({ severity: "review", kind: "markup", text: "formatting", message: "Unsupported formatting was removed. Only paragraphs, “- ” lists and **bold** are kept." });
    }
    const { error } = await supabase.rpc("edit_draft_section", {
      p_draft_id: args.draftId,
      p_key: args.key,
      p_expected_revision: args.expectedRevision,
      p_title: SECTION_TITLES[args.key],
      p_blocks: parsed.blocks,
      p_flags: flags,
      p_basis: computeBasis(inputs.intake, inputs.lineItems, inputs.caseStudyIds),
    });
    if (error) return sectionRpcFailure(error) ?? (await fail(error, "draft.section_edit", userId, args.proposalId));
    const blocked = flags.filter((f) => f.severity === "blocked").length;
    return {
      ok: true,
      flags: flags.length,
      message: flags.length
        ? `Saved. ${blocked ? `${blocked} blocked item${blocked === 1 ? "" : "s"} and ` : ""}${flags.length - blocked} to review — see the flags under the section.`
        : "Saved. No flags.",
    };
  } catch (err) {
    return fail(err, "draft.section_edit", userId, args.proposalId);
  }
}

// ---------------------------------------------------------------- regenerate one section

export async function regenerateSection(
  supabase: UserClient,
  userId: string,
  args: { proposalId: string; draftId: string; key: SectionKey; expectedRevision: number; intakeRevision: number; instruction: string },
): Promise<AiActionResult> {
  try {
    const settings = await loadSettings(supabase);
    const inputs = await loadInputs(supabase, args.proposalId);
    if (!inputs) return { ok: false, message: "Proposal not found. It may have been removed; go back to the Register." };
    if (inputs.revision !== args.intakeRevision) {
      return { ok: false, stale: true, message: "The intake changed since this page loaded. Let it save, then try again." };
    }
    const latest = await loadDecisions(supabase, args.proposalId);
    if (!latest) return { ok: false, message: "Check the intake first." };
    const sections = await loadSections(supabase, args.draftId);
    const current = sections.find((s) => s.key === args.key);
    const title = current?.title ?? SECTION_TITLES[args.key];

    // Everything sent is scrubbed: hand-edited text could contain amounts or emails.
    const payload = buildPayload({
      intake: inputs.intake,
      lineItems: inputs.lineItems,
      attachments: inputs.attachments,
      caseStudies: inputs.caseStudies,
      decisions: latest.decisions,
      includeTimelineLength: true,
    });
    const others = sections
      .filter((s) => s.key !== args.key)
      .map((s) => block("section", { key: s.key, title: s.title }, scrubText(blocksToText(s.blocks))))
      .join("\n");
    const instruction = scrubText(args.instruction.trim().slice(0, 300));
    const user = sectionUserMessage({
      key: args.key,
      title,
      dataBlock: payload.text,
      otherSections: others ? block("current_proposal", { readonly: "true" }, others) : "",
      currentText: current ? block("section_to_rewrite", { key: args.key }, scrubText(blocksToText(current.blocks))) : "",
      instruction: instruction ? block("salesperson_request", {}, instruction) : "",
    });

    const model = settings.draft_model;
    const { data: run, error: rErr } = await supabase.rpc("ai_reserve_run", {
      p_proposal_id: args.proposalId,
      p_purpose: "section",
      p_model: model,
      p_reserve_micro_usd: reservationMicroUsd(model, SECTION_SYSTEM.length + user.length, SECTION_MAX_TOKENS),
      p_expected_revision: args.intakeRevision,
    });
    if (rErr) return rpcFailure(rErr) ?? (await fail(rErr, "ai.section.reserve", userId, args.proposalId));
    const runId = run as string;

    const r = await callStructured({
      model,
      effort: settings.draft_effort,
      system: SECTION_SYSTEM,
      user,
      schema: sectionOutputSchema,
      maxTokens: SECTION_MAX_TOKENS,
      timeoutMs: SECTION_TIMEOUT_MS,
      maxRetries: 1,
    });
    if (!r.ok) {
      const reported = await reportError(new Error(`AI section failed: ${r.kind}: ${r.detail}`), {
        area: "ai.section",
        userId,
        path: `/proposals/${args.proposalId}`,
        details: { runId, kind: r.kind, model, key: args.key, durationMs: r.durationMs },
      });
      await finishRun(runId, r, reported.reference);
      return { ok: false, message: `${AI_ERROR_MESSAGES[r.kind]} The section is unchanged.`, reference: reported.reference };
    }
    await finishRun(runId, r, null);

    const extras = await loadCheckExtras(args.proposalId, inputs.attachments);
    const checked = finalizeDraft(
      {
        sections: [{ key: args.key, blocks: r.data.blocks, claims: r.data.claims }],
        notes_for_salesperson: r.data.note_for_salesperson ? [r.data.note_for_salesperson] : [],
      },
      { sources: payload.sources, ...extras },
    );
    const section = checked.sections[0];
    if (!section) {
      return fail(
        new Error(`AI section empty: ${args.key}; notes: ${checked.notes.join(" | ")}`),
        "ai.section.empty",
        userId,
        args.proposalId,
        checked.notes[0] ?? "The AI returned an empty section, so nothing changed. Try again or write it by hand.",
      );
    }

    const { data: outcome, error: sErr } = await supabase.rpc("save_section_regeneration", {
      p_draft_id: args.draftId,
      p_key: args.key,
      p_run_id: runId,
      p_expected_revision: args.expectedRevision,
      p_blocks: section.blocks,
      p_sources: section.sources,
      p_flags: section.flags,
      p_basis: computeBasis(inputs.intake, inputs.lineItems, inputs.caseStudyIds),
      p_instruction: instruction,
    });
    if (sErr) return sectionRpcFailure(sErr) ?? (await fail(sErr, "ai.section.save", userId, args.proposalId));

    const flagCount = section.flags.length;
    const cost = `${(r.durationMs / 1000).toFixed(0)} s`;
    const note = checked.notes.length ? ` Note: ${checked.notes.join(" ")}` : "";
    return {
      ok: true,
      message:
        outcome === "candidate"
          ? `New version ready beside your edited text — choose which to keep (${cost}).${note}`
          : `${title} regenerated: ${flagCount ? `${flagCount} flag${flagCount === 1 ? "" : "s"} to check` : "no flags"} (${cost}).${note}`,
    };
  } catch (err) {
    return fail(err, "ai.section", userId, args.proposalId);
  }
}

// ---------------------------------------------------------------- choose / confirm

export async function chooseSectionVersion(
  supabase: UserClient,
  userId: string,
  args: { proposalId: string; draftId: string; key: SectionKey; expectedRevision: number; choice: "new" | "keep" },
): Promise<AiActionResult> {
  const { error } = await supabase.rpc("resolve_section_candidate", {
    p_draft_id: args.draftId,
    p_key: args.key,
    p_expected_revision: args.expectedRevision,
    p_choice: args.choice,
  });
  if (error) return sectionRpcFailure(error) ?? (await fail(error, "draft.section_choice", userId, args.proposalId));
  return { ok: true, message: args.choice === "new" ? "Using the new version. Your edited text is kept in the history." : "Kept your text." };
}

export async function confirmSectionCurrent(
  supabase: UserClient,
  userId: string,
  args: { proposalId: string; draftId: string; key: SectionKey; expectedRevision: number },
): Promise<AiActionResult> {
  try {
    const inputs = await loadInputs(supabase, args.proposalId);
    if (!inputs) return { ok: false, message: "Proposal not found. It may have been removed; go back to the Register." };
    const { error } = await supabase.rpc("confirm_section_current", {
      p_draft_id: args.draftId,
      p_key: args.key,
      p_expected_revision: args.expectedRevision,
      p_basis: computeBasis(inputs.intake, inputs.lineItems, inputs.caseStudyIds),
    });
    if (error) return sectionRpcFailure(error) ?? (await fail(error, "draft.section_confirm", userId, args.proposalId));
    return { ok: true, message: "Marked as still correct." };
  } catch (err) {
    return fail(err, "draft.section_confirm", userId, args.proposalId);
  }
}
