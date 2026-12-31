import "server-only";
import { reportError } from "@/lib/errors";
import { internalDomainsFrom } from "@/lib/intake/email";
import { buildFillSuggestions, fillOutputSchema, type FillFile } from "@/lib/fill/suggestions";
import { createServiceClient } from "@/lib/supabase/admin";
import { injectionFindings } from "./checks";
import { AI_ERROR_MESSAGES, callStructured } from "./client";
import { formatMicroUsd, reservationMicroUsd } from "./models";
import { FILL_SYSTEM, fillUserMessage } from "./prompts";
import { fileBlocks } from "./redact";
import { fail, finishRun, loadCheckExtras, loadInputs, loadSettings, rpcFailure, type AiActionResult, type AiSettings, type UserClient } from "./run";

const FILL_MAX_TOKENS = 5_000;
const FILL_TIMEOUT_MS = 60_000;

/**
 * "Fill in from your files": one Claude call on the client-facing files
 * (scrubbed of amounts and emails) for the written fields, plus code finders
 * on the raw text for amounts, emails and dates. Saves suggestions only;
 * nothing is applied to the intake until the salesperson accepts it.
 */
export async function runFill(supabase: UserClient, userId: string, proposalId: string, expectedRevision: number): Promise<AiActionResult> {
  let settings: AiSettings | null = null;
  try {
    settings = await loadSettings(supabase);
    const inputs = await loadInputs(supabase, proposalId);
    if (!inputs) return { ok: false, message: "Proposal not found." };
    if (inputs.revision !== expectedRevision) {
      return { ok: false, stale: true, message: "The details changed since this page loaded. Let them save, then try again." };
    }

    // Same rules as every AI call: no internal-only files, no old proposals, no unreadable files.
    const blocks = fileBlocks(inputs.attachments);
    if (blocks.files.length === 0) {
      return { ok: false, message: "There are no readable client files to fill from. Add or paste a file on the Files step (internal-only files and old proposals are never used)." };
    }
    const rawById = new Map(inputs.attachments.map((a) => [a.id, a.extracted_text ?? ""]));
    const files: FillFile[] = blocks.files.map((f) => ({
      ref: f.ref,
      attachmentId: f.attachmentId,
      fileName: f.fileName,
      sent: blocks.sources.find((s) => s.id === f.ref)!.text,
      raw: rawById.get(f.attachmentId) ?? "",
    }));

    const service = createServiceClient();
    const [{ otherClientNames, oldProposalTexts }, owner, domains] = await Promise.all([
      loadCheckExtras(proposalId, inputs.attachments),
      supabase.from("proposals").select("owner_id").eq("id", proposalId).single(),
      service.from("profiles").select("id, email"),
    ]);
    if (owner.error) throw owner.error;
    if (domains.error) throw domains.error;
    const ownerEmail = (domains.data ?? []).find((p) => p.id === owner.data.owner_id)?.email ?? "";

    const model = settings.analysis_model;
    const user = fillUserMessage(blocks.parts.join("\n\n"));
    const { data: run, error: rErr } = await supabase.rpc("ai_reserve_run", {
      p_proposal_id: proposalId,
      p_purpose: "fill",
      p_model: model,
      p_reserve_micro_usd: reservationMicroUsd(model, FILL_SYSTEM.length + user.length, FILL_MAX_TOKENS),
      p_expected_revision: expectedRevision,
    });
    if (rErr) return rpcFailure(rErr, settings) ?? (await fail(rErr, "ai.fill.reserve", userId, proposalId));
    const runId = run as string;

    const r = await callStructured({
      model,
      effort: settings.analysis_effort,
      system: FILL_SYSTEM,
      user,
      schema: fillOutputSchema,
      maxTokens: FILL_MAX_TOKENS,
      timeoutMs: FILL_TIMEOUT_MS,
      maxRetries: 2,
    });
    if (!r.ok) {
      const reported = await reportError(new Error(`AI fill failed: ${r.kind}: ${r.detail}`), {
        area: "ai.fill",
        userId,
        path: `/proposals/${proposalId}`,
        details: { runId, kind: r.kind, model, durationMs: r.durationMs },
      });
      await finishRun(runId, r, reported.reference);
      return { ok: false, message: `${AI_ERROR_MESSAGES[r.kind]} Your details are unchanged.`, reference: reported.reference };
    }
    await finishRun(runId, r, null);

    const result = buildFillSuggestions({
      ai: r.data,
      files,
      intake: inputs.intake,
      otherClientNames,
      oldProposalTexts,
      internalDomains: [...internalDomainsFrom((domains.data ?? []).map((p) => p.email as string))],
      salespersonEmail: ownerEmail,
    });
    const injected = injectionFindings(blocks.sources).map(
      (f) => `${f.file_name} contains text aimed at the AI (“${f.quote.slice(0, 160)}”). It was treated as information only and not followed.`,
    );
    const notes = [...blocks.notes, ...injected, ...result.notes].slice(0, 30).map((n) => n.slice(0, 500));

    const { error: sErr } = await supabase.rpc("save_fill_suggestions", {
      p_proposal_id: proposalId,
      p_run_id: runId,
      p_intake_revision: inputs.revision,
      p_suggestions: result.suggestions,
      p_notes: notes,
    });
    if (sErr) return rpcFailure(sErr, settings) ?? (await fail(sErr, "ai.fill.save", userId, proposalId));

    const n = result.suggestions.filter((s) => s.kind !== "missing").length;
    const m = result.suggestions.length - n;
    return {
      ok: true,
      message: `${n} suggestion${n === 1 ? "" : "s"} from ${files.length} file${files.length === 1 ? "" : "s"}${m ? `, ${m} detail${m === 1 ? "" : "s"} still missing` : ""} (${formatMicroUsd(r.costMicroUsd)}). Check each one before using it.`,
    };
  } catch (err) {
    return fail(err, "ai.fill", userId, proposalId);
  }
}
