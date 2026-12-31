import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { hasRole, requireUserWithClient } from "@/lib/auth";
import { todayInTimeZone } from "@/lib/intake/dates";
import { loadProposalForEdit } from "@/lib/proposals/load";
import { computeBasis } from "@/lib/draft/basis";
import { loadAiState } from "@/lib/proposals/load-ai";
import { loadFillState } from "@/lib/proposals/load-fill";
import { loadCaseStudyChoice } from "@/lib/proposals/load-case-studies";
import { loadRemovalRequest } from "@/lib/proposals/load-removal";
import { STATUS_LABELS } from "@/lib/proposals/status";
import { defaultStep, isStepKey, nextAction, trackStage, type StepContext } from "@/lib/proposals/steps";
import { loadVersions } from "@/lib/versions/load";
import { AiPanel } from "./ai-panel";
import { ApprovalPanel } from "./approval-panel";
import { AttachmentsPanel } from "./attachments-panel";
import { ProposalHistory } from "./history";
import { IntakeWorkspace } from "./intake-workspace";
import { OutcomePanel, PreparedByOtherNotice } from "./outcome-panel";
import { PreviewPanel } from "./preview-panel";
import { RemovalPanel, RemovalRequestBanner } from "./removal-panel";
import { ProposalSteps } from "./proposal-steps";

// AI drafting runs as a server action on this page; allow for a slow model answer.
export const maxDuration = 300;

const SHORT_VERSION_STATE: Record<string, string> = { in_review: "in review", approved: "approved", changes_requested: "changes asked" };

async function ProposalWorkspace({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const { user, supabase } = await requireUserWithClient();
  const proposal = await loadProposalForEdit(supabase, user, id);
  if (!proposal) notFound();
  const [aiState, versions, fill, caseStudyChoice, removalRequest] = await Promise.all([
    loadAiState(supabase, proposal.id),
    loadVersions(supabase, proposal.id),
    loadFillState(supabase, proposal.id),
    loadCaseStudyChoice(supabase, proposal.id),
    loadRemovalRequest(supabase, proposal.id),
  ]);
  const fillableFiles = proposal.attachments.filter((a) => !a.is_internal && a.purpose !== "old_proposal" && (a.status === "read" || a.status === "partial") && a.extracted_chars > 0).length;
  const isOwner = proposal.ownerId === user.id;

  const today = todayInTimeZone(proposal.timeZone);

  const stepContext: StepContext = {
    status: proposal.status,
    hasDraft: !!aiState.draft,
    hasAttachments: proposal.attachments.length > 0,
    hasCompany: proposal.intake.company_name.trim() !== "",
    isOwner,
    isManager: hasRole(user, "manager"),
  };
  const initialStep = isStepKey(sp.step) ? sp.step : defaultStep(stepContext);
  const shownVersion = versions.find((v) => v.state === "in_review" || v.state === "approved") ?? versions[0];
  const steps = [
    { key: "files" as const, label: "Files", note: proposal.attachments.length ? String(proposal.attachments.length) : undefined },
    { key: "details" as const, label: "Details" },
    { key: "draft" as const, label: "Draft", note: aiState.draft ? "Written" : undefined },
    { key: "review" as const, label: "Review and send", note: shownVersion && SHORT_VERSION_STATE[shownVersion.state] ? `v${shownVersion.number} ${trackStage(proposal.status) === 3 && shownVersion.state === "approved" ? "sent" : SHORT_VERSION_STATE[shownVersion.state]}` : undefined },
    { key: "outcome" as const, label: "Outcome" },
    { key: "activity" as const, label: "Activity" },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-sm text-zinc-500">
            <Link href="/" className="hover:underline">
              Register
            </Link>{" "}
            / {proposal.reference}
          </p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-zinc-900">
            {proposal.intake.company_name.trim() || "New proposal"}
          </h1>
          <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-zinc-600">
            <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-xs font-medium text-zinc-700">
              {STATUS_LABELS[proposal.status] ?? proposal.status}
            </span>
            {proposal.isTest ? (
              <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800">
                Test proposal
              </span>
            ) : null}
            <span>Owner: {proposal.ownerName}</span>
          </p>
        </div>
      </div>

      {removalRequest ? <RemovalRequestBanner request={removalRequest} timeZone={proposal.timeZone} /> : null}

      <Suspense fallback={null}>
        <PreparedByOtherNotice supabase={supabase} proposalId={proposal.id} ownerId={proposal.ownerId} />
      </Suspense>

      {!proposal.canEdit ? (
        <div className="rounded-lg border border-zinc-200 bg-zinc-50 px-4 py-3 text-sm text-zinc-700">
          {proposal.ownerId === user.id
            ? ["awaiting_approval", "approved", "accepted_by_provider", "bounced", "expired"].includes(proposal.status)
              ? `This proposal is ${(STATUS_LABELS[proposal.status] ?? proposal.status).toLowerCase()} and can’t be edited. To change it, use “${proposal.status === "awaiting_approval" ? "Withdraw to edit" : proposal.status === "approved" ? "Reopen for changes" : proposal.status === "expired" ? "Reopen to resubmit" : "Reopen to send a correction"}” on the “Review and send” step.`
              : `This proposal is ${(STATUS_LABELS[proposal.status] ?? proposal.status).toLowerCase()} and can’t be edited.`
            : "You are viewing someone else’s proposal. Only the owner can edit it."}
        </div>
      ) : null}

      <ProposalSteps
        proposalId={proposal.id}
        status={proposal.status}
        stepInAddress={isStepKey(sp.step)}
        initialStep={initialStep}
        steps={steps}
        next={nextAction(stepContext)}
        track={trackStage(proposal.status)}
        panels={{
          files: <AttachmentsPanel proposalId={proposal.id} attachments={proposal.attachments} canEdit={proposal.canEdit} />,
          details: (
            <IntakeWorkspace
              key={proposal.id}
              proposalId={proposal.id}
              initialRevision={proposal.revision}
              initialIntake={proposal.intake}
              initialLineItems={proposal.lineItems}
              initialDuplicates={proposal.duplicates}
              attachments={proposal.attachments}
              canEdit={proposal.canEdit}
              salespersonEmail={proposal.ownerEmail}
              internalDomains={proposal.internalDomains}
              timeZone={proposal.timeZone}
              today={today}
              fill={fill}
              fillableFiles={fillableFiles}
              caseStudies={caseStudyChoice}
            />
          ),
          draft: (
            <div className="space-y-6">
              <AiPanel
                proposalId={proposal.id}
                canEdit={proposal.canEdit}
                initialRevision={proposal.revision}
                state={aiState}
                timeZone={proposal.timeZone}
                initialBasis={computeBasis(proposal.intake, proposal.lineItems, caseStudyChoice.chosenIds)}
              />
              <PreviewPanel
                proposalId={proposal.id}
                initialRevision={proposal.revision}
                draftVersion={aiState.draft ? `${aiState.draft.id}:${aiState.draft.sections.map((x) => `${x.key}${x.revision}`).join(",")}` : "none"}
              />
            </div>
          ),
          review: (
            <ApprovalPanel
              proposalId={proposal.id}
              isOwner={isOwner}
              proposalStatus={proposal.status}
              canSubmit={isOwner && hasRole(user, "salesperson") && ["draft", "changes_requested", "needs_information"].includes(proposal.status)}
              versions={versions}
              timeZone={proposal.timeZone}
              initialRevision={proposal.revision}
            />
          ),
          outcome: (
            <Suspense fallback={<div className="h-24 animate-pulse rounded-xl bg-zinc-100" aria-label="Loading outcome" />}>
              <OutcomePanel supabase={supabase} user={user} proposalId={proposal.id} timeZone={proposal.timeZone} today={today} />
            </Suspense>
          ),
          activity: (
            <div className="space-y-6">
              <Suspense fallback={<div className="h-24 animate-pulse rounded-xl bg-zinc-100" aria-label="Loading history" />}>
                <ProposalHistory supabase={supabase} proposalId={proposal.id} timeZone={proposal.timeZone} />
              </Suspense>
              <RemovalPanel
                proposalId={proposal.id}
                reference={proposal.reference}
                status={proposal.status}
                request={removalRequest}
                userId={user.id}
                isAdmin={hasRole(user, "admin")}
                timeZone={proposal.timeZone}
              />
            </div>
          ),
        }}
      />
    </div>
  );
}

export default function ProposalPage({ params, searchParams }: PageProps<"/proposals/[id]">) {
  return (
    <Suspense fallback={<div className="h-48 animate-pulse rounded-xl bg-zinc-100" aria-label="Loading proposal" />}>
      <ProposalWorkspace params={params} searchParams={searchParams} />
    </Suspense>
  );
}
