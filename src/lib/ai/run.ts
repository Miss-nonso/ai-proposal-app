import "server-only";
import type { PostgrestError } from "@supabase/supabase-js";
import { isSimulatedFailure, reportError } from "@/lib/errors";
import type { Intake, LineItem } from "@/lib/intake/types";
import { orderChosen, type ChosenCaseStudy } from "@/lib/content/case-studies";
import { computeBasis } from "@/lib/draft/basis";
import { createServiceClient } from "@/lib/supabase/admin";
import { codeFindings, finalizeDraft, finalizeFindings, injectionFindings } from "./checks";
import { AI_ERROR_MESSAGES, callStructured, type AiCallResult } from "./client";
import { isAllowedModel, reservationMicroUsd, type Effort, type ModelId } from "./models";
import { ANALYSIS_SYSTEM, DRAFT_SYSTEM, analysisUserMessage, draftUserMessage } from "./prompts";
import { buildPayload, type FindingDecision, type PayloadAttachment } from "./redact";
import { analysisOutputSchema, draftOutputSchema, type StoredFinding } from "./schemas";

export type UserClient = Awaited<ReturnType<typeof import("@/lib/supabase/server").createUserClient>>;

export type AiActionResult =
  | { ok: true; message: string }
  | { ok: false; message: string; reference?: string; stale?: boolean };

const ANALYSIS_MAX_TOKENS = 6_000;
const DRAFT_MAX_TOKENS = 14_000;
const ANALYSIS_TIMEOUT_MS = 60_000;
const DRAFT_TIMEOUT_MS = 120_000;

export type AiSettings = {
  daily_spend_cap_micro_usd: number;
  analysis_model: ModelId;
  draft_model: ModelId;
  analysis_effort: Effort;
  draft_effort: Effort;
};

const EFFORTS: Effort[] = ["low", "medium", "high"];

export async function loadSettings(supabase: UserClient): Promise<AiSettings> {
  const { data, error } = await supabase.from("app_settings").select("value").eq("key", "ai_settings").maybeSingle();
  if (error) throw error;
  const v = (data?.value ?? {}) as Record<string, unknown>;
  return {
    daily_spend_cap_micro_usd: typeof v.daily_spend_cap_micro_usd === "number" ? v.daily_spend_cap_micro_usd : 3_000_000,
    analysis_model: isAllowedModel(v.analysis_model) ? v.analysis_model : "claude-sonnet-5-5",
    draft_model: isAllowedModel(v.draft_model) ? v.draft_model : "claude-sonnet-5-5",
    analysis_effort: EFFORTS.includes(v.analysis_effort as Effort) ? (v.analysis_effort as Effort) : "low",
    draft_effort: EFFORTS.includes(v.draft_effort as Effort) ? (v.draft_effort as Effort) : "low",
  };
}

const INTAKE_COLUMNS =
  "revision, company_name, contact_name, greeting_name, client_email, client_email_confirmed, call_date, client_needs, project_scope, goals, recommended_services, deliverables, internal_notes, pricing_type, tax_treatment, deposit_mode, deposit_bps, payment_terms, validity_days, timeline_mode, duration_value, duration_unit, start_date, end_date, start_condition, timeline_notes, case_study_ids";

export async function loadInputs(supabase: UserClient, proposalId: string) {
  const [intakeRes, itemsRes, attRes] = await Promise.all([
    supabase.from("proposal_intakes").select(INTAKE_COLUMNS).eq("proposal_id", proposalId).maybeSingle(),
    supabase
      .from("proposal_line_items")
      .select("kind, description, quantity_centi, unit, unit_price_cents, unit_price_max_cents, billing, is_optional")
      .eq("proposal_id", proposalId)
      .order("position"),
    supabase
      .from("attachments")
      .select("id, file_name, purpose, status, is_internal, extracted_text")
      .eq("proposal_id", proposalId)
      .order("created_at"),
  ]);
  for (const r of [intakeRes, itemsRes, attRes]) if (r.error) throw r.error;
  if (!intakeRes.data) return null;
  const { case_study_ids, ...i } = intakeRes.data;
  const caseStudyIds = ((case_study_ids ?? []) as string[]).filter(Boolean);
  let caseStudies: ChosenCaseStudy[] = [];
  let unavailableCaseStudies = 0;
  if (caseStudyIds.length) {
    // Only cleared, active case studies are used (also for admins, who can see the others).
    const { data, error } = await supabase
      .from("case_studies")
      .select("id, revision, title, client_label, summary, body")
      .in("id", caseStudyIds)
      .eq("cleared", true)
      .is("archived_at", null);
    if (error) throw error;
    const ordered = orderChosen(caseStudyIds, (data ?? []) as ChosenCaseStudy[]);
    caseStudies = ordered.chosen;
    unavailableCaseStudies = ordered.unavailable;
  }
  const intake: Intake = {
    ...i,
    call_date: i.call_date ?? "",
    pricing_type: i.pricing_type ?? "",
    tax_treatment: i.tax_treatment ?? "",
    deposit_mode: i.deposit_mode ?? "",
    payment_terms: i.payment_terms ?? "",
    timeline_mode: i.timeline_mode ?? "",
    duration_unit: i.duration_unit ?? "",
    start_date: i.start_date ?? "",
    end_date: i.end_date ?? "",
  };
  const lineItems = (itemsRes.data ?? []).map((li) => ({
    ...li,
    unit_price_cents: li.unit_price_cents === null ? null : Number(li.unit_price_cents),
    unit_price_max_cents: li.unit_price_max_cents === null ? null : Number(li.unit_price_max_cents),
  })) as LineItem[];
  return {
    revision: i.revision as number,
    intake,
    lineItems,
    attachments: (attRes.data ?? []) as PayloadAttachment[],
    caseStudyIds,
    caseStudies,
    unavailableCaseStudies,
  };
}

/** Maps errors raised by the database functions to messages. */
export function rpcFailure(error: PostgrestError): AiActionResult | null {
  switch (error.code) {
    case "PX409":
      return { ok: false, stale: true, message: "The intake changed since this page loaded. Let it save, then try again." };
    case "PX423":
      return { ok: false, message: error.message };
    case "PX402":
      return {
        ok: false,
        message: "Today’s AI limit for the team is reached. It resets at midnight, business time. An admin can change the limit.",
      };
    case "PX429": {
      if (error.message === "busy") {
        return { ok: false, message: "Another AI task of yours is still running. Wait for it to finish, then try again." };
      }
      const n = error.message.split(":")[1];
      return { ok: false, message: `This proposal reached today’s limit${n ? ` of ${n}` : ""} for this AI action. It resets at midnight, business time.` };
    }
    // PX503 (failure switch) is not mapped here: it goes through fail() so it gets a reference ID.
    case "42501":
      return { ok: false, message: "You can’t change this proposal (not yours, not editable now, or your access changed)." };
    default:
      return null;
  }
}

export async function finishRun(runId: string, r: AiCallResult<unknown>, errorReference: string | null) {
  const service = createServiceClient();
  const { error } = await service.rpc("ai_finish_run", {
    p_run_id: runId,
    p_status: r.ok ? "succeeded" : "failed",
    p_served_model: r.servedModel.slice(0, 60),
    p_input_tokens: r.usage.inputTokens,
    p_output_tokens: r.usage.outputTokens,
    p_cache_read_tokens: r.usage.cacheReadTokens,
    p_cache_write_tokens: r.usage.cacheWriteTokens,
    p_cost_micro_usd: r.costMicroUsd,
    p_duration_ms: r.durationMs,
    p_stop_reason: r.stopReason,
    p_error_kind: r.ok ? null : r.kind,
    p_error_reference: errorReference,
  });
  // If this fails the reservation stays counted at its (higher) estimate, so the ceiling is still safe.
  if (error) await reportError(error, { area: "ai.finish", details: { runId } });
}

export async function fail(err: unknown, area: string, userId: string, proposalId: string, message?: string): Promise<AiActionResult> {
  const reported = await reportError(err, { area, userId, path: `/proposals/${proposalId}` });
  // A failure-switch error keeps its specific message even when the caller passed a generic one.
  if (isSimulatedFailure(err)) return { ok: false, message: reported.message, reference: reported.reference };
  return { ok: false, message: message ?? reported.message, reference: reported.reference };
}

/** The latest intake check and the salesperson's decisions on it, as the prompt needs them. */
export async function loadDecisions(supabase: UserClient, proposalId: string): Promise<{ analysisId: string; decisions: FindingDecision[] } | null> {
  const { data: analysis, error } = await supabase
    .from("intake_analyses")
    .select("id, findings, analysis_decisions (finding_id, decision)")
    .eq("proposal_id", proposalId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  if (!analysis) return null;
  const decided = new Map((analysis.analysis_decisions ?? []).map((d: { finding_id: string; decision: string }) => [d.finding_id, d.decision]));
  const decisions: FindingDecision[] = (analysis.findings as StoredFinding[])
    .filter((f) => decided.has(f.id))
    .map((f) => ({ kind: f.kind, title: f.title, detail: f.detail, field: f.field, decision: decided.get(f.id)! }));
  return { analysisId: analysis.id as string, decisions };
}

/** For the checks: other clients' names, and old-proposal text (never sent to Claude). */
export async function loadCheckExtras(proposalId: string, attachments: PayloadAttachment[]) {
  const service = createServiceClient();
  const { data: others, error } = await service
    .from("proposals")
    .select("company_name")
    .neq("id", proposalId)
    .neq("company_name", "")
    .limit(5000);
  if (error) throw error;
  return {
    otherClientNames: (others ?? []).map((o) => o.company_name as string),
    oldProposalTexts: attachments.filter((a) => a.purpose === "old_proposal" && a.extracted_text).map((a) => a.extracted_text as string),
  };
}

// ---------------------------------------------------------------- analysis

export async function runAnalysis(supabase: UserClient, userId: string, proposalId: string, expectedRevision: number): Promise<AiActionResult> {
  let settings: AiSettings | null = null;
  try {
    settings = await loadSettings(supabase);
    const inputs = await loadInputs(supabase, proposalId);
    if (!inputs) return { ok: false, message: "Proposal not found. It may have been removed; go back to the Register." };
    if (inputs.revision !== expectedRevision) {
      return { ok: false, stale: true, message: "The intake changed since this page loaded. Let it save, then try again." };
    }

    const code = codeFindings(inputs.intake);
    const payload = buildPayload({ intake: inputs.intake, lineItems: inputs.lineItems, attachments: inputs.attachments, caseStudies: inputs.caseStudies, includeTimelineLength: true });
    const fileNames = new Map(payload.files.map((f) => [f.ref, f.fileName]));
    const allCodeFindings = [...code.findings, ...injectionFindings(payload.sources)];

    let runId: string | null = null;
    let summary = "";
    let findings: StoredFinding[];

    if (!code.enoughForAi) {
      // Nothing for the AI to review yet: report the gaps without spending anything.
      findings = finalizeFindings(null, allCodeFindings, payload.sources, fileNames);
      summary = "The intake is too thin to review. Fill in the blocking items first.";
    } else {
      const model = settings.analysis_model;
      const user = analysisUserMessage(payload.text);
      const { data: run, error: rErr } = await supabase.rpc("ai_reserve_run", {
        p_proposal_id: proposalId,
        p_purpose: "analysis",
        p_model: model,
        p_reserve_micro_usd: reservationMicroUsd(model, ANALYSIS_SYSTEM.length + user.length, ANALYSIS_MAX_TOKENS),
        p_expected_revision: expectedRevision,
      });
      if (rErr) return rpcFailure(rErr) ?? (await fail(rErr, "ai.analysis.reserve", userId, proposalId));
      runId = run as string;

      const r = await callStructured({
        model,
        effort: settings.analysis_effort,
        system: ANALYSIS_SYSTEM,
        user,
        schema: analysisOutputSchema,
        maxTokens: ANALYSIS_MAX_TOKENS,
        timeoutMs: ANALYSIS_TIMEOUT_MS,
        maxRetries: 2,
      });
      if (!r.ok) {
        const reported = await reportError(new Error(`AI analysis failed: ${r.kind}: ${r.detail}`), {
          area: "ai.analysis",
          userId,
          path: `/proposals/${proposalId}`,
          details: { runId, kind: r.kind, model, durationMs: r.durationMs },
        });
        await finishRun(runId, r, reported.reference);
        return { ok: false, message: AI_ERROR_MESSAGES[r.kind], reference: reported.reference };
      }
      await finishRun(runId, r, null);
      summary = r.data.summary.slice(0, 2000);
      // The AI can call the intake ready even when a required field is empty; don't let the summary say so.
      const codeBlocking = code.findings.filter((f) => f.blocking).length;
      if (codeBlocking > 0) {
        summary = `Not ready for drafting: ${codeBlocking === 1 ? "a required field is" : `${codeBlocking} required fields are`} empty (marked below). AI review: ${summary}`.slice(0, 2000);
      }
      findings = finalizeFindings(r.data, allCodeFindings, payload.sources, fileNames);
    }

    const { error: sErr } = await supabase.rpc("save_analysis", {
      p_proposal_id: proposalId,
      p_run_id: runId,
      p_intake_revision: inputs.revision,
      p_summary: summary,
      p_findings: findings,
    });
    if (sErr) return rpcFailure(sErr) ?? (await fail(sErr, "ai.analysis.save", userId, proposalId));

    const blocking = findings.filter((f) => f.blocking).length;
    return {
      ok: true,
      message:
        findings.length === 0
          ? "No issues found. You can generate the draft."
          : `${findings.length} finding${findings.length === 1 ? "" : "s"}${blocking ? `, ${blocking} needing a decision before drafting` : ""}.`,
    };
  } catch (err) {
    return fail(err, "ai.analysis", userId, proposalId);
  }
}

// ---------------------------------------------------------------- draft

export async function runDraft(supabase: UserClient, userId: string, proposalId: string, expectedRevision: number): Promise<AiActionResult> {
  let settings: AiSettings | null = null;
  try {
    settings = await loadSettings(supabase);
    const inputs = await loadInputs(supabase, proposalId);
    if (!inputs) return { ok: false, message: "Proposal not found. It may have been removed; go back to the Register." };
    if (inputs.revision !== expectedRevision) {
      return { ok: false, stale: true, message: "The intake changed since this page loaded. Let it save, then try again." };
    }

    const latest = await loadDecisions(supabase, proposalId);
    if (!latest) return { ok: false, message: "Check the intake first." };
    const { analysisId, decisions } = latest;
    const { otherClientNames, oldProposalTexts } = await loadCheckExtras(proposalId, inputs.attachments);

    const payload = buildPayload({
      intake: inputs.intake,
      lineItems: inputs.lineItems,
      attachments: inputs.attachments,
      caseStudies: inputs.caseStudies,
      decisions,
      includeTimelineLength: true,
    });
    const model = settings.draft_model;
    const user = draftUserMessage(payload.text);

    const { data: run, error: rErr } = await supabase.rpc("ai_reserve_run", {
      p_proposal_id: proposalId,
      p_purpose: "draft",
      p_model: model,
      p_reserve_micro_usd: reservationMicroUsd(model, DRAFT_SYSTEM.length + user.length, DRAFT_MAX_TOKENS),
      p_expected_revision: expectedRevision,
    });
    if (rErr) return rpcFailure(rErr) ?? (await fail(rErr, "ai.draft.reserve", userId, proposalId));
    const runId = run as string;

    const r = await callStructured({
      model,
      effort: settings.draft_effort,
      system: DRAFT_SYSTEM,
      user,
      schema: draftOutputSchema,
      maxTokens: DRAFT_MAX_TOKENS,
      timeoutMs: DRAFT_TIMEOUT_MS,
      maxRetries: 1,
    });
    if (!r.ok) {
      const reported = await reportError(new Error(`AI draft failed: ${r.kind}: ${r.detail}`), {
        area: "ai.draft",
        userId,
        path: `/proposals/${proposalId}`,
        details: { runId, kind: r.kind, model, durationMs: r.durationMs },
      });
      await finishRun(runId, r, reported.reference);
      return { ok: false, message: `${AI_ERROR_MESSAGES[r.kind]} Your previous draft is unchanged.`, reference: reported.reference };
    }
    await finishRun(runId, r, null);

    const checked = finalizeDraft(r.data, {
      sources: payload.sources,
      otherClientNames,
      oldProposalTexts,
    });
    const basis = computeBasis(inputs.intake, inputs.lineItems, inputs.caseStudyIds);
    // An answer missing most sections is not worth keeping (seen once in testing).
    if (checked.sections.length === 0 || checked.missing.length >= 3) {
      return fail(
        new Error(`AI draft incomplete: ${checked.sections.length} sections, missing ${checked.missing.join(", ")}`),
        "ai.draft.incomplete",
        userId,
        proposalId,
        `The AI returned an incomplete draft (${checked.sections.length} of ${checked.sections.length + checked.missing.length} sections), so it was not saved. Your previous draft is unchanged; try again.`,
      );
    }
    const notes = [
      ...payload.notes,
      ...checked.notes,
      ...(checked.missing.length ? [`Missing section${checked.missing.length === 1 ? "" : "s"}: ${checked.missing.join(", ")}. Regenerate or write ${checked.missing.length === 1 ? "it" : "them"} by hand.`] : []),
    ];

    const { data: saved, error: sErr } = await supabase.rpc("save_draft", {
      p_proposal_id: proposalId,
      p_run_id: runId,
      p_analysis_id: analysisId,
      // The database accepts at most 60 flags per section; keep the blocking ones first.
      p_sections: checked.sections.map((sec) => ({
        ...sec,
        flags: [...sec.flags].sort((a, b) => Number(b.severity === "blocked") - Number(a.severity === "blocked")).slice(0, 60),
        basis,
      })),
      p_notes: notes,
    });
    if (sErr) return rpcFailure(sErr) ?? (await fail(sErr, "ai.draft.save", userId, proposalId));

    const blocked = checked.sections.reduce((n, s) => n + s.flags.filter((f) => f.severity === "blocked").length, 0);
    const review = checked.sections.reduce((n, s) => n + s.flags.filter((f) => f.severity === "review").length, 0);
    const number = Array.isArray(saved) ? saved[0]?.number : undefined;
    return {
      ok: true,
      message: `Draft ${number ?? ""} ready: ${blocked} blocked, ${review} to review (${(r.durationMs / 1000).toFixed(0)} s).`,
    };
  } catch (err) {
    return fail(err, "ai.draft", userId, proposalId);
  }
}
