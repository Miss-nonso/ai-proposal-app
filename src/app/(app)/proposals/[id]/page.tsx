import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { hasRole, requireUserWithClient } from "@/lib/auth";
import { todayInTimeZone } from "@/lib/intake/dates";
import { loadProposalForEdit } from "@/lib/proposals/load";
import { computeBasis } from "@/lib/draft/basis";
import { loadAiState } from "@/lib/proposals/load-ai";
import { STATUS_LABELS } from "@/lib/proposals/status";
import { loadVersions } from "@/lib/versions/load";
import { AiPanel } from "./ai-panel";
import { ApprovalPanel } from "./approval-panel";
import { AttachmentsPanel } from "./attachments-panel";
import { ProposalHistory } from "./history";
import { IntakeWorkspace } from "./intake-workspace";
import { OutcomePanel, PreparedByOtherNotice } from "./outcome-panel";
import { PreviewPanel } from "./preview-panel";

// AI drafting runs as a server action on this page; allow for a slow model answer.
export const maxDuration = 300;

async function ProposalWorkspace({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { user, supabase } = await requireUserWithClient();
  const proposal = await loadProposalForEdit(supabase, user, id);
  if (!proposal) notFound();
  const [aiState, versions] = await Promise.all([loadAiState(supabase, proposal.id), loadVersions(supabase, proposal.id)]);
  const isOwner = proposal.ownerId === user.id;

  const today = todayInTimeZone(proposal.timeZone);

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

      <Suspense fallback={null}>
        <PreparedByOtherNotice supabase={supabase} proposalId={proposal.id} ownerId={proposal.ownerId} />
      </Suspense>

      {!proposal.canEdit ? (
        <div className="rounded-lg border border-zinc-200 bg-zinc-50 px-4 py-3 text-sm text-zinc-700">
          {proposal.ownerId === user.id
            ? ["awaiting_approval", "approved", "accepted_by_provider", "bounced", "expired"].includes(proposal.status)
              ? `This proposal is ${(STATUS_LABELS[proposal.status] ?? proposal.status).toLowerCase()} and can’t be edited. To change it, use “${proposal.status === "awaiting_approval" ? "Withdraw to edit" : proposal.status === "approved" ? "Reopen for changes" : proposal.status === "expired" ? "Reopen to resubmit" : "Reopen to send a correction"}” in the Approval section below.`
              : `This proposal is ${(STATUS_LABELS[proposal.status] ?? proposal.status).toLowerCase()} and can’t be edited.`
            : "You are viewing someone else’s proposal. Only the owner can edit it."}
        </div>
      ) : null}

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
      >
        <AttachmentsPanel proposalId={proposal.id} attachments={proposal.attachments} canEdit={proposal.canEdit} />
      </IntakeWorkspace>

      <AiPanel
        proposalId={proposal.id}
        canEdit={proposal.canEdit}
        initialRevision={proposal.revision}
        state={aiState}
        timeZone={proposal.timeZone}
        initialBasis={computeBasis(proposal.intake, proposal.lineItems)}
      />

      <ApprovalPanel
        proposalId={proposal.id}
        isOwner={isOwner}
        proposalStatus={proposal.status}
        canSubmit={isOwner && hasRole(user, "salesperson") && ["draft", "changes_requested", "needs_information"].includes(proposal.status)}
        versions={versions}
        timeZone={proposal.timeZone}
        initialRevision={proposal.revision}
      />

      <Suspense fallback={<div className="h-24 animate-pulse rounded-xl bg-zinc-100" aria-label="Loading outcome" />}>
        <OutcomePanel supabase={supabase} user={user} proposalId={proposal.id} timeZone={proposal.timeZone} today={today} />
      </Suspense>

      <PreviewPanel
        proposalId={proposal.id}
        initialRevision={proposal.revision}
        draftVersion={aiState.draft ? `${aiState.draft.id}:${aiState.draft.sections.map((x) => `${x.key}${x.revision}`).join(",")}` : "none"}
      />

      <Suspense fallback={<div className="h-24 animate-pulse rounded-xl bg-zinc-100" aria-label="Loading history" />}>
        <ProposalHistory supabase={supabase} proposalId={proposal.id} timeZone={proposal.timeZone} />
      </Suspense>
    </div>
  );
}

export default function ProposalPage({ params }: PageProps<"/proposals/[id]">) {
  return (
    <Suspense fallback={<div className="h-48 animate-pulse rounded-xl bg-zinc-100" aria-label="Loading proposal" />}>
      <ProposalWorkspace params={params} />
    </Suspense>
  );
}
