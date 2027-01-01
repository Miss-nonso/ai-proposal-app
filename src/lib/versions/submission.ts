import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { createElement } from "react";
import { renderToBuffer } from "@react-pdf/renderer";
import type { PostgrestError } from "@supabase/supabase-js";
import { blockText, buildCorpus, checkSectionText } from "@/lib/ai/checks";
import { buildPayload } from "@/lib/ai/redact";
import { loadCheckExtras, loadInputs, type UserClient } from "@/lib/ai/run";
import { SECTION_TITLES, type Block, type Flag, type SectionKey, type SourceRef } from "@/lib/ai/schemas";
import { hasRole, type CurrentUser } from "@/lib/auth";
import { toPrinted, type ChosenCaseStudy } from "@/lib/content/case-studies";
import { changedParts, computeBasis, BASIS_LABELS, type Basis } from "@/lib/draft/basis";
import { isSimulatedFailure, reportError } from "@/lib/errors";
import { formatIsoDate, todayInTimeZone } from "@/lib/intake/dates";
import { serverEnv } from "@/lib/env";
import { linkUrl, newLinkToken } from "@/lib/links/token";
import { validateIntake } from "@/lib/intake/validate";
import { addDays, buildDocData } from "@/lib/pdf/proposal-data";
import { loadProposalForEdit } from "@/lib/proposals/load";
import { missingRequiredSettings, snapshotFromRows, type SettingsSnapshot } from "@/lib/settings/schema";
import { createServiceClient } from "@/lib/supabase/admin";
import { registerPdfFonts } from "@/pdf/fonts";
import { ProposalDocument } from "@/pdf/proposal-document";
import { buildClientEmail, priceWarnings, versionTotals, type PriceWarning } from "./content";

export const VERSION_BUCKET = "proposal-versions";

/** Something that must be fixed before submitting, with where to fix it. */
export type Blocker = { where: string; message: string };
/** Something the salesperson must confirm they checked. */
export type ReviewItem = { section: string; message: string; text?: string };

export type SubmitCheck = {
  blockers: Blocker[];
  reviewItems: ReviewItem[];
  warnings: PriceWarning[];
};

export type SubmitResult = {
  ok: boolean;
  message: string;
  reference?: string;
  versionId?: string;
  check?: SubmitCheck;
  needsAcknowledgement?: boolean;
  stale?: boolean;
};

type SectionRow = {
  key: SectionKey;
  position: number;
  blocks: Block[];
  sources: SourceRef[];
  flags: Flag[];
  origin: "ai" | "edited";
  basis: Basis | null;
  candidate: unknown;
};

type Gathered = SubmitCheck & {
  proposal: NonNullable<Awaited<ReturnType<typeof loadProposalForEdit>>>;
  settings: SettingsSnapshot;
  sections: SectionRow[];
  caseStudies: ChosenCaseStudy[];
  today: string;
};

const SUBMITTABLE = new Set(["draft", "changes_requested"]);

/**
 * Runs every check that decides whether a proposal can be submitted. All of it
 * runs on the server, on freshly loaded data; the browser's checks are a preview.
 */
async function gather(supabase: UserClient, user: CurrentUser, proposalId: string): Promise<Gathered | null> {
  const proposal = await loadProposalForEdit(supabase, user, proposalId);
  if (!proposal) return null;
  const today = todayInTimeZone(proposal.timeZone);
  const blockers: Blocker[] = [];
  const reviewItems: ReviewItem[] = [];

  if (proposal.ownerId !== user.id || !hasRole(user, "salesperson")) {
    blockers.push({ where: "Proposal", message: "Only the salesperson who owns this proposal can submit it." });
  } else if (proposal.status === "needs_information") {
    blockers.push({ where: "AI drafting", message: "Decide the items marked “needs a decision” in the intake check first." });
  } else if (!SUBMITTABLE.has(proposal.status)) {
    blockers.push({ where: "Proposal", message: "This proposal is already submitted or closed. Refresh the page to see where it is now." });
  }

  // Intake rules (the same rules the form shows), on the saved data.
  const issues = validateIntake(proposal.intake, proposal.lineItems, {
    today,
    salespersonEmail: proposal.ownerEmail,
    internalDomains: new Set(proposal.internalDomains),
    duplicates: proposal.duplicates,
    attachments: proposal.attachments,
  });
  for (const i of issues) {
    if (i.severity === "blocking") blockers.push({ where: "Intake", message: i.message });
    if (i.severity === "confirm") blockers.push({ where: "Intake", message: `${i.message} (Use “Confirm” next to the client email.)` });
  }

  // Settings every proposal prints.
  const { data: settingRows, error: sErr } = await supabase.from("app_settings").select("key, value");
  if (sErr) throw sErr;
  // The rate card is hidden from salespeople by row-level security. The
  // proposal was loaded as this user above, so read it with the service client
  // for the price warnings only (their messages don't print the limits).
  const { data: rateRow, error: rErr } = await createServiceClient()
    .from("app_settings")
    .select("key, value")
    .eq("key", "rate_card")
    .maybeSingle();
  if (rErr) throw rErr;
  const settings = snapshotFromRows([...(settingRows ?? []).filter((r) => r.key !== "rate_card"), ...(rateRow ? [rateRow] : [])]);
  for (const m of missingRequiredSettings(settings)) {
    blockers.push({ where: "Settings", message: `${m} is not set. Ask an admin to fill it in under Admin → Content library.` });
  }

  // The draft: every section current, nothing waiting for a choice, checks re-run on today's text.
  const { data: draft, error: dErr } = await supabase
    .from("drafts")
    .select("id, intake_revision, draft_sections (key, position, blocks, sources, flags, origin, basis, candidate)")
    .eq("proposal_id", proposalId)
    .order("number", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (dErr) throw dErr;
  const sections = [...((draft?.draft_sections ?? []) as SectionRow[])].sort((a, b) => a.position - b.position);
  if (!draft || sections.length === 0) {
    blockers.push({ where: "AI drafting", message: "There is no proposal text yet. Generate a draft first." });
  }

  // Chosen case studies are loaded fresh (cleared and active only) and printed as approved.
  const inputs = await loadInputs(supabase, proposalId);
  const caseStudies = inputs?.caseStudies ?? [];
  if (inputs && inputs.unavailableCaseStudies > 0) {
    blockers.push({
      where: "Case studies",
      message: `${inputs.unavailableCaseStudies === 1 ? "A chosen case study was" : `${inputs.unavailableCaseStudies} chosen case studies were`} retired or is no longer cleared for client use. Remove it on the Details step.`,
    });
  }
  if (inputs && sections.length) {
    const basisNow = computeBasis(inputs.intake, inputs.lineItems, inputs.caseStudyIds);
    const payload = buildPayload({
      intake: inputs.intake,
      lineItems: inputs.lineItems,
      attachments: inputs.attachments,
      caseStudies: inputs.caseStudies,
      includeTimelineLength: true,
    });
    const extras = await loadCheckExtras(proposalId, inputs.attachments);
    const { corpusNorm, corpusNumbers } = buildCorpus(payload.sources);
    const intakeChanged = draft!.intake_revision !== inputs.revision;

    for (const sec of sections) {
      const title = SECTION_TITLES[sec.key];
      if (sec.candidate) {
        blockers.push({ where: title, message: "A regenerated version is waiting. Choose “Keep my text” or “Use the new version”." });
      }
      const stale = changedParts({ key: sec.key, sources: sec.sources, basis: sec.basis ?? {} }, basisNow);
      if (stale.length) {
        blockers.push({
          where: title,
          message: `May be out of date (the ${stale.map((p) => BASIS_LABELS[p]).join(", ")} changed). Regenerate it, edit it, or press “Still correct”.`,
        });
      } else if (intakeChanged && Object.keys(sec.basis ?? {}).length === 0) {
        reviewItems.push({ section: title, message: "Written before the intake changed, and can’t be checked automatically. Read it again." });
      }

      // Re-run the code checks on the current text, and keep the earlier source checks.
      const fresh = checkSectionText(blockText(sec.blocks), { sources: payload.sources, ...extras }, corpusNorm, corpusNumbers);
      const kept = (sec.flags ?? []).filter((f) => f.kind === "unverified_source" || f.kind === "markup");
      const seen = new Set<string>();
      for (const f of [...fresh, ...kept]) {
        const k = `${f.severity}|${f.kind}|${f.text}`;
        if (seen.has(k)) continue;
        seen.add(k);
        if (f.severity === "blocked") blockers.push({ where: title, message: `${f.message ?? "Not allowed in the proposal text"}: “${f.text}”. Edit the section.` });
        else reviewItems.push({ section: title, message: f.message ?? "Check this", text: f.text });
      }
    }
  }

  const warnings = priceWarnings(proposal.intake, proposal.lineItems, settings.rateCard);
  return { proposal, settings, sections, caseStudies, today, blockers, reviewItems, warnings };
}

/** Pre-check for the submit panel: what blocks, what needs confirming, what the approver will see. */
export async function checkSubmission(supabase: UserClient, user: CurrentUser, proposalId: string): Promise<SubmitResult> {
  try {
    const g = await gather(supabase, user, proposalId);
    if (!g) return { ok: false, message: "Proposal not found. It may have been removed; go back to the Register." };
    const check = { blockers: g.blockers, reviewItems: g.reviewItems, warnings: g.warnings };
    return {
      ok: g.blockers.length === 0,
      message: g.blockers.length ? `${g.blockers.length} thing${g.blockers.length === 1 ? "" : "s"} to fix before submitting.` : "Ready to submit.",
      check,
    };
  } catch (err) {
    const r = await reportError(err, { area: "version.check", userId: user.id, details: { proposalId } });
    return { ok: false, message: r.message, reference: r.reference };
  }
}

function submitRpcFailure(error: PostgrestError): SubmitResult | null {
  if (error.code === "PX409") {
    return {
      ok: false,
      stale: true,
      message:
        error.message === "stale"
          ? "Something changed while the PDF was being built (the intake, a section, or another submission). Check the page and submit again."
          : error.message,
    };
  }
  if (error.code === "22023") return { ok: false, message: error.message };
  if (error.code === "42501") return { ok: false, message: "You can’t submit this proposal (not yours, or your access changed)." };
  return null;
}

/**
 * Submits for approval: re-runs every check, builds the PDF once (no watermark),
 * stores it privately with its SHA-256 hash, freezes the email and settings,
 * then asks the database to create the version (which checks again).
 */
export async function submitForApproval(
  supabase: UserClient,
  user: CurrentUser,
  args: { proposalId: string; acknowledge: boolean; effortMinutes?: number | null },
): Promise<SubmitResult> {
  const service = createServiceClient();
  let uploadedPath: string | null = null;
  let buildId: string | null = null;
  try {
    const g = await gather(supabase, user, args.proposalId);
    if (!g) return { ok: false, message: "Proposal not found. It may have been removed; go back to the Register." };
    const check = { blockers: g.blockers, reviewItems: g.reviewItems, warnings: g.warnings };
    if (g.blockers.length) return { ok: false, message: "Fix the items below before submitting.", check };
    if (g.reviewItems.length && !args.acknowledge) {
      return { ok: false, needsAcknowledgement: true, message: "Confirm you have checked the items marked for review.", check };
    }

    const { proposal, settings } = g;
    const [stateRes, versionsRes, failRes, ownerRes] = await Promise.all([
      supabase.rpc("draft_state", { p_proposal_id: proposal.id }),
      supabase.from("proposal_versions").select("number").eq("proposal_id", proposal.id).order("number", { ascending: false }).limit(1),
      supabase.rpc("failure_active", { p_target: "pdf" }),
      service.from("profiles").select("full_name, job_title, email").eq("id", proposal.ownerId).single(),
    ]);
    for (const r of [stateRes, versionsRes, failRes, ownerRes]) if (r.error) throw r.error;
    if (failRes.data === true) throw new Error("Simulated failure: PDF creation (failure switch is on)");
    const number = ((versionsRes.data?.[0]?.number as number | undefined) ?? 0) + 1;
    const owner = ownerRes.data!;

    let logo = null;
    if (settings.profile.logo_path) {
      const { data, error } = await service.storage.from("branding").download(settings.profile.logo_path);
      if (error) throw error;
      logo = { data: Buffer.from(await data.arrayBuffer()), format: settings.profile.logo_path.endsWith(".png") ? ("png" as const) : ("jpg" as const) };
    }

    const doc = buildDocData({
      reference: proposal.reference,
      version: number,
      issueDateIso: g.today,
      intake: proposal.intake,
      lineItems: proposal.lineItems,
      sections: g.sections.map((s) => ({ key: s.key, blocks: s.blocks })),
      caseStudies: g.caseStudies.map(toPrinted),
      settings,
      owner: { name: owner.full_name, title: owner.job_title, email: owner.email },
      logo,
      watermark: null,
    });

    registerPdfFonts();
    const pdf = await renderToBuffer(createElement(ProposalDocument, { d: doc }) as Parameters<typeof renderToBuffer>[0]);
    const sha256 = createHash("sha256").update(pdf).digest("hex");

    uploadedPath = `${proposal.id}/v${number}-${randomUUID()}.pdf`;
    const up = await service.storage.from(VERSION_BUCKET).upload(uploadedPath, pdf, { contentType: "application/pdf", upsert: false });
    if (up.error) {
      uploadedPath = null;
      throw up.error;
    }

    // If an earlier version already reached the mail server, this one goes out as a correction.
    const { data: lastSent, error: lsErr } = await supabase
      .from("deliveries")
      .select("accepted_at, updated_at, proposal_versions (number)")
      .eq("proposal_id", proposal.id)
      .eq("state", "accepted_by_provider")
      .order("updated_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (lsErr) throw lsErr;
    const replaces = lastSent
      ? {
          number: (lastSent.proposal_versions as unknown as { number: number }).number,
          sentOn: formatIsoDate(todayInTimeZone(proposal.timeZone, new Date(lastSent.accepted_at ?? lastSent.updated_at))),
        }
      : null;

    // The private link is created now and printed in the frozen email (approved as is);
    // the database keeps only its hash, and it works only once the email is accepted.
    const validUntil = addDays(g.today, proposal.intake.validity_days ?? settings.terms.default_validity_days);
    const link = newLinkToken();
    const email = buildClientEmail({
      intake: proposal.intake,
      reference: proposal.reference,
      salespersonName: owner.full_name,
      companyName: settings.profile.company_name,
      replaces,
      link: { url: linkUrl(serverEnv().APP_BASE_URL, link.token), until: formatIsoDate(validUntil) },
    });
    const { internal_notes: _notes, ...frozenIntake } = proposal.intake;
    void _notes; // never stored in a version: internal notes are not part of the proposal
    const { logo: _logo, ...docWithoutLogo } = doc;
    void _logo;

    const { data: build, error: bErr } = await service
      .from("version_builds")
      .insert({
        proposal_id: proposal.id,
        built_for: user.id,
        number,
        intake_revision: proposal.revision,
        draft_state: stateRes.data as string,
        snapshot: {
          intake: frozenIntake,
          line_items: proposal.lineItems,
          sections: g.sections.map((s) => ({ key: s.key, title: SECTION_TITLES[s.key], blocks: s.blocks, sources: s.sources, origin: s.origin })),
          // The approved text as printed; later library edits never change this version.
          case_studies: g.caseStudies.map((c) => ({ id: c.id, revision: c.revision, title: c.title, client_label: c.client_label, body: c.body })),
          // The rate card is not frozen: salespeople can read their versions.
          settings: { profile: settings.profile, terms: settings.terms, timeZone: settings.timeZone, selfApproval: settings.selfApproval },
          doc: docWithoutLogo,
          logo_path: settings.profile.logo_path,
          owner: { name: owner.full_name, title: owner.job_title, email: owner.email },
        },
        pdf_path: uploadedPath,
        pdf_sha256: sha256,
        pdf_bytes: pdf.length,
        recipient_email: email.recipientEmail,
        recipient_name: email.recipientName,
        reply_to: doc.signatory.email || owner.email,
        email_subject: email.subject,
        email_body: email.body,
        issue_date: g.today,
        valid_until: validUntil,
        link_token_hash: link.hash,
        totals: versionTotals(proposal.intake, proposal.lineItems),
        warnings: g.warnings,
        review_flags: g.reviewItems,
      })
      .select("id")
      .single();
    if (bErr) throw bErr;
    buildId = build.id as string;

    const { data: versionId, error: vErr } = await supabase.rpc("submit_version", { p_build_id: buildId, p_acknowledge_flags: args.acknowledge });
    if (vErr) {
      await cleanup(service, buildId, uploadedPath);
      return submitRpcFailure(vErr) ?? (await failed(vErr, user.id, proposal.id));
    }
    const message = `Version ${number} submitted for approval. Its PDF and email are now frozen.`;
    if (!args.effortMinutes) return { ok: true, versionId: versionId as string, message };
    // The time answer is optional: if it can't be saved, the submission still stands.
    const { error: eErr } = await supabase.rpc("record_version_effort", { p_version_id: versionId, p_minutes: args.effortMinutes });
    if (!eErr) return { ok: true, versionId: versionId as string, message };
    const rep = await reportError(eErr, { area: "version.effort", userId: user.id, details: { proposalId: proposal.id } });
    return {
      ok: true,
      versionId: versionId as string,
      message: `${message} The time you entered wasn’t saved (reference ${rep.reference}); the submission is not affected.`,
    };
  } catch (err) {
    await cleanup(service, buildId, uploadedPath);
    return failed(err, user.id, args.proposalId);
  }
}

async function cleanup(service: ReturnType<typeof createServiceClient>, buildId: string | null, path: string | null) {
  try {
    if (buildId) await service.from("version_builds").delete().eq("id", buildId);
    if (path) await service.storage.from(VERSION_BUCKET).remove([path]);
  } catch {
    // Best effort: a leftover build expires after 15 minutes and can't be submitted.
  }
}

async function failed(err: unknown, userId: string, proposalId: string): Promise<SubmitResult> {
  const r = await reportError(err, { area: "version.submit", userId, details: { proposalId } });
  return {
    ok: false,
    reference: r.reference,
    // Failure-switch errors (PDF, logging) already say what failed and that nothing changed.
    message: isSimulatedFailure(err) ? r.message : `${r.message} Nothing was submitted; you can try again.`,
  };
}
