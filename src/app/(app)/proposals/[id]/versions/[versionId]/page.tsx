import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { hasRole, requireUserWithClient } from "@/lib/auth";
import { formatIsoDate, todayInTimeZone } from "@/lib/intake/dates";
import { VERSION_STATE_LABELS } from "@/lib/proposals/status";
import { snapshotFromRows } from "@/lib/settings/schema";
import { totalsText } from "@/lib/versions/content";
import { loadVersion } from "@/lib/versions/load";
import { DecisionForm } from "./decision-form";
import { LINK_STATUS_LABELS, linkStatus } from "@/lib/links/status";
import { BounceForm, ReaddressForm, ResolveForm, RevokeLinkButton } from "./delivery-actions";

export const metadata: Metadata = { title: "Proposal version · Proposals" };

const DELIVERY_LABELS: Record<string, string> = {
  sending: "Sending",
  accepted_by_provider: "Accepted by the mail server",
  failed: "Not sent",
  delivery_not_confirmed: "Not confirmed",
  bounced: "Bounced",
};
const DELIVERY_TONE: Record<string, string> = {
  sending: "bg-sky-100 text-sky-800",
  accepted_by_provider: "bg-emerald-100 text-emerald-800",
  failed: "bg-red-100 text-red-800",
  delivery_not_confirmed: "bg-amber-100 text-amber-900",
  bounced: "bg-red-100 text-red-800",
};

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-0.5 py-1.5 sm:grid-cols-[8rem_1fr] sm:gap-3">
      <dt className="text-xs font-medium uppercase tracking-wide text-zinc-500 sm:pt-0.5">{label}</dt>
      <dd className="break-words text-sm text-zinc-900">{children}</dd>
    </div>
  );
}

async function VersionContent({ params }: { params: Promise<{ id: string; versionId: string }> }) {
  const { id, versionId } = await params;
  const { user, supabase } = await requireUserWithClient();
  const v = await loadVersion(supabase, id, versionId);
  if (!v) notFound();
  const [{ data: settingRows, error }, { data: deliveries, error: dErr }, { data: link, error: lErr }] = await Promise.all([
    supabase.from("app_settings").select("key, value"),
    supabase
      .from("deliveries")
      .select("id, recipient_email, state, attempt, is_test, subject, message_id, error, outcome_note, resolved_at, created_at, updated_at, accepted_at")
      .eq("version_id", versionId)
      .order("created_at", { ascending: false }),
    supabase
      .from("proposal_links")
      .select("id, expires_at, revoked_at, revoke_reason, last_request_at, created_at")
      .eq("version_id", versionId)
      .maybeSingle(),
  ]);
  if (error) throw error;
  if (dErr) throw dErr;
  if (lErr) throw lErr;
  const { data: visits, error: visErr } = link
    ? await supabase.from("link_visits").select("id, visited_at, what, outcome, browser").eq("link_id", link.id).order("visited_at", { ascending: false }).limit(20)
    : { data: [], error: null };
  if (visErr) throw visErr;
  const settings = snapshotFromRows(settingRows ?? []);
  const tz = settings.timeZone;
  const fmt = (iso: string) => new Date(iso).toLocaleString("en-GB", { timeZone: tz, dateStyle: "medium", timeStyle: "short" });
  const today = todayInTimeZone(tz);
  const expired = v.validUntil < today;
  const waitingDays = Math.floor((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${v.createdAt.slice(0, 10)}T00:00:00Z`)) / 86_400_000);
  const pdfUrl = `/api/proposals/${v.proposalId}/versions/${v.id}/pdf`;
  const canDecide = hasRole(user, "manager") && v.state === "in_review" && v.proposalStatus === "awaiting_approval";
  const selfApproval = v.createdBy === user.id || v.ownerId === user.id;
  const mayAct = (v.ownerId === user.id && hasRole(user, "salesperson")) || hasRole(user, "manager");
  const openDelivery = (deliveries ?? []).find((d) => d.state !== "failed");
  const canSend = mayAct && v.state === "approved" && v.isLatest && v.proposalStatus === "approved" && !expired && !openDelivery;
  const isOwner = v.ownerId === user.id && hasRole(user, "salesperson");
  const canReaddress = isOwner && v.state === "approved" && v.isLatest && v.proposalStatus === "bounced" && !expired;
  const lStatus = link ? linkStatus(link, (deliveries ?? []).some((d) => d.state === "accepted_by_provider")) : null;

  return (
    <div className="space-y-6">
      <div>
        <p className="text-sm text-zinc-500">
          <Link href="/" className="hover:underline">
            Register
          </Link>{" "}
          /{" "}
          <Link href={`/proposals/${v.proposalId}`} className="hover:underline">
            {v.reference}
          </Link>{" "}
          / Version {v.number}
        </p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight text-zinc-900">{v.clientCompany || "Proposal"}</h1>
        <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-zinc-600">
          <span
            className={`rounded-full px-2 py-0.5 text-xs font-medium ${
              v.state === "approved" ? "bg-emerald-100 text-emerald-800" : v.state === "in_review" ? "bg-sky-100 text-sky-800" : "bg-zinc-100 text-zinc-700"
            }`}
          >
            {VERSION_STATE_LABELS[v.state] ?? v.state}
          </span>
          <span>
            Prepared by {v.preparedBy} · submitted {fmt(v.createdAt)}
            {v.state === "in_review" ? ` · waiting ${waitingDays === 0 ? "less than a day" : `${waitingDays} day${waitingDays === 1 ? "" : "s"}`}` : ""}
          </span>
        </p>
        {v.readdressedFrom ? (
          <p className="mt-2 rounded-md bg-sky-50 px-3 py-2 text-sm text-sky-900">
            Address correction of{" "}
            <Link href={`/proposals/${v.proposalId}/versions/${v.readdressedFrom.id}`} className="underline">
              version {v.readdressedFrom.number}
            </Link>
            , whose email bounced. The PDF and email text are the same approved file (same SHA-256); only the recipient changed.
          </p>
        ) : null}
        {!v.isLatest ? (
          <p className="mt-2 rounded-md bg-zinc-100 px-3 py-2 text-sm text-zinc-700">A newer version of this proposal exists. This one is kept for the record.</p>
        ) : null}
      </div>

      <div className="grid gap-6 lg:grid-cols-[1fr_22rem]">
        <div className="space-y-6">
          <section className="space-y-3 rounded-xl border border-zinc-200 bg-white p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-zinc-900">The exact PDF</h2>
              <div className="flex gap-2">
                <a href={pdfUrl} target="_blank" rel="noopener" className="rounded-md border border-zinc-300 px-2.5 py-1 text-sm hover:bg-zinc-50">
                  Open PDF
                </a>
                {v.state === "approved" ? (
                  <a href={`${pdfUrl}?final=1`} className="rounded-md bg-zinc-900 px-2.5 py-1 text-sm font-medium text-white hover:bg-zinc-700">
                    Download final PDF
                  </a>
                ) : null}
              </div>
            </div>
            <p className="break-all text-xs text-zinc-500">
              SHA-256 {v.pdfSha256} · {(v.pdfBytes / 1024).toFixed(0)} KB. This file was built once at submission and is never rebuilt.
            </p>
            <iframe src={pdfUrl} title={`PDF of version ${v.number}`} className="h-[70vh] min-h-[420px] w-full rounded-lg border border-zinc-200" />
            <p className="text-xs text-zinc-500">If the PDF doesn’t show here (some phones), use Open PDF.</p>
          </section>

          <section className="space-y-3 rounded-xl border border-zinc-200 bg-white p-5">
            <h2 className="text-base font-semibold text-zinc-900">The exact email</h2>
            <dl className="divide-y divide-zinc-100">
              <Row label="To">
                {v.recipientName} &lt;{v.recipientEmail}&gt;
              </Row>
              <Row label="Reply-to">{v.replyTo}</Row>
              <Row label="Subject">{v.emailSubject}</Row>
              <Row label="Attachment">
                {v.reference}-v{v.number}.pdf
              </Row>
            </dl>
            <div className="whitespace-pre-wrap rounded-lg bg-zinc-50 p-4 text-sm leading-relaxed text-zinc-900">{v.emailBody}</div>
            {canSend ? (
              <Link
                href={`/proposals/${v.proposalId}/versions/${v.id}/send`}
                className="inline-block rounded-md bg-emerald-700 px-3 py-2 text-sm font-medium text-white hover:bg-emerald-800"
              >
                Review and send…
              </Link>
            ) : null}
          </section>

          {deliveries?.length ? (
            <section className="space-y-3 rounded-xl border border-zinc-200 bg-white p-5">
              <h2 className="text-base font-semibold text-zinc-900">Sending</h2>
              <ul className="space-y-3">
                {deliveries.map((d) => (
                  <li key={d.id} className="rounded-lg border border-zinc-200 p-3 text-sm">
                    <p className="flex flex-wrap items-center gap-2">
                      <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${DELIVERY_TONE[d.state] ?? "bg-zinc-100 text-zinc-700"}`}>
                        {DELIVERY_LABELS[d.state] ?? d.state}
                      </span>
                      <span className="text-zinc-800">to {d.recipient_email}</span>
                      {d.is_test ? <span className="text-xs text-amber-800">test mode</span> : null}
                    </p>
                    <p className="mt-1 text-xs text-zinc-500">
                      Started {fmt(d.created_at)}
                      {d.accepted_at ? ` · accepted ${fmt(d.accepted_at)}` : ` · updated ${fmt(d.updated_at)}`}
                      {d.attempt > 1 ? ` · attempt ${d.attempt}` : ""}
                    </p>
                    {d.state === "sending" ? (
                      <p className="mt-1 text-xs text-amber-900">
                        Being sent. If this stays for more than a few minutes, the outcome is unknown: search the sending mailbox’s Sent folder for “
                        {d.subject}”. It will not be sent again automatically.
                      </p>
                    ) : null}
                    {d.state === "delivery_not_confirmed" ? (
                      hasRole(user, "manager") ? (
                        <ResolveForm deliveryId={d.id} subject={d.subject} />
                      ) : (
                        <p className="mt-1 text-xs text-amber-900">
                          The outcome is unknown. A manager checks the sending mailbox’s Sent folder for “{d.subject}” and records whether it was sent. It
                          will not be sent again automatically.
                        </p>
                      )
                    ) : null}
                    {d.outcome_note ? (
                      <p className="mt-1 text-xs text-zinc-700">
                        {d.state === "bounced" ? "Bounce" : "Checked"}
                        {d.resolved_at ? ` (${fmt(d.resolved_at)})` : ""}: {d.outcome_note}
                      </p>
                    ) : null}
                    {d.state === "accepted_by_provider" && mayAct ? <BounceForm deliveryId={d.id} /> : null}
                    {d.state === "bounced" && canReaddress && d.recipient_email === v.recipientEmail.trim().toLowerCase() ? (
                      <ReaddressForm versionId={v.id} proposalId={v.proposalId} bounced={d.recipient_email} />
                    ) : null}
                    {d.state === "bounced" && !canReaddress && v.isLatest && v.proposalStatus === "bounced" ? (
                      <p className="mt-1 text-xs text-zinc-600">
                        {expired
                          ? "The price validity has ended: the salesperson reopens the proposal and submits a new version."
                          : "The salesperson who owns this proposal can correct the address; the new version needs approval."}
                      </p>
                    ) : null}
                    {d.state === "failed" ? <p className="mt-1 text-xs text-red-800">Not sent: {d.error || "the mail server did not accept it"}. Safe to try again.</p> : null}
                    <p className="mt-1 break-all font-mono text-[11px] text-zinc-400">Message-ID {d.message_id}</p>
                  </li>
                ))}
              </ul>
              <p className="text-xs text-zinc-500">“Accepted” means the mail server took the email. SMTP can’t confirm it reached the inbox. Bounces arrive as emails in the sending mailbox; record them here.</p>
            </section>
          ) : null}
          {link && lStatus ? (
            <section className="space-y-3 rounded-xl border border-zinc-200 bg-white p-5">
              <h2 className="text-base font-semibold text-zinc-900">Private link</h2>
              <dl>
                <Row label="Status">{LINK_STATUS_LABELS[lStatus]}</Row>
                <Row label="Works until">{fmt(link.expires_at)}</Row>
                {link.revoked_at ? <Row label="Stopped">{fmt(link.revoked_at)}</Row> : null}
                {link.last_request_at ? <Row label="Client asked">For an updated proposal, {fmt(link.last_request_at)}</Row> : null}
              </dl>
              <p className="text-xs text-zinc-500">
                The link is in the email above. Visits are listed for checking only: mail scanners open links too, so a visit doesn’t mean the client read it.
              </p>
              {visits && visits.length ? (
                <ul className="divide-y divide-zinc-100 text-sm">
                  {visits.map((x) => (
                    <li key={x.id} className="flex flex-wrap gap-x-3 py-1">
                      <span className="text-zinc-500">{fmt(x.visited_at)}</span>
                      <span>{x.what === "pdf" ? "Opened the PDF" : x.what === "request" ? "Asked for an updated proposal" : "Opened the page"}</span>
                      <span className="text-zinc-500">{x.browser}</span>
                      {x.outcome !== "ok" && x.outcome !== "requested" ? <span className="text-zinc-500">({x.outcome.replace("_", " ")})</span> : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-zinc-600">No visits yet.</p>
              )}
              {mayAct && !link.revoked_at ? <RevokeLinkButton linkId={link.id} /> : null}
            </section>
          ) : null}
        </div>

        <aside className="space-y-6">
          <section className="space-y-2 rounded-xl border border-zinc-200 bg-white p-5">
            <h2 className="text-base font-semibold text-zinc-900">Summary</h2>
            <dl className="divide-y divide-zinc-100">
              <Row label="Amounts">
                {v.totals.length ? (
                  <ul>
                    {totalsText(v.totals).map((t) => (
                      <li key={t}>{t}</li>
                    ))}
                  </ul>
                ) : (
                  "—"
                )}
              </Row>
              <Row label="Owner">{v.ownerName}</Row>
              <Row label="Issued">{formatIsoDate(v.issueDate)}</Row>
              <Row label="Valid until">
                <span className={expired ? "font-medium text-red-700" : ""}>
                  {formatIsoDate(v.validUntil)}
                  {expired ? " — expired; must be resubmitted" : ""}
                </span>
              </Row>
            </dl>
          </section>

          {v.warnings.length ? (
            <section className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-5 text-sm text-amber-950">
              <h2 className="text-base font-semibold">Price warnings</h2>
              <ul className="list-disc space-y-1 pl-5">
                {v.warnings.map((w, i) => (
                  <li key={i}>{w.message}</li>
                ))}
              </ul>
            </section>
          ) : null}

          {v.reviewFlags.length ? (
            <section className="space-y-2 rounded-xl border border-zinc-200 bg-white p-5 text-sm">
              <h2 className="text-base font-semibold text-zinc-900">Checked by the salesperson</h2>
              <p className="text-zinc-600">The salesperson confirmed they checked these before submitting.</p>
              <ul className="list-disc space-y-1 pl-5 text-zinc-800">
                {v.reviewFlags.map((r, i) => (
                  <li key={i}>
                    <span className="font-medium">{r.section}:</span> {r.message}
                    {r.text ? ` (“${r.text}”)` : ""}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <section className="space-y-3 rounded-xl border border-zinc-200 bg-white p-5">
            <h2 className="text-base font-semibold text-zinc-900">Decision</h2>
            {v.decision ? (
              <div className="text-sm text-zinc-800">
                <p>
                  {v.decision.decision === "approved" ? "Approved" : "Changes requested"} by {v.decision.by}, {fmt(v.decision.at)}
                  {v.decision.selfApproval ? " (self-approval)" : ""}.
                </p>
                {v.decision.comment ? <p className="mt-1 whitespace-pre-wrap text-zinc-700">{v.decision.comment}</p> : null}
              </div>
            ) : canDecide ? (
              expired ? (
                <p className="text-sm text-red-700">The price validity has ended, so this version can’t be approved. Request changes so the salesperson resubmits it.</p>
              ) : null
            ) : (
              <p className="text-sm text-zinc-600">
                {v.state === "in_review" ? "Waiting for a manager." : v.state === "withdrawn" ? "Withdrawn by the salesperson before a decision." : "No decision recorded."}
              </p>
            )}
            {canDecide && !v.decision ? (
              <DecisionForm
                versionId={v.id}
                warnings={v.warnings.map((w) => w.message)}
                selfApproval={selfApproval}
                selfApprovalAllowed={settings.selfApproval}
              />
            ) : null}
          </section>
        </aside>
      </div>
    </div>
  );
}

export default function VersionPage({ params }: PageProps<"/proposals/[id]/versions/[versionId]">) {
  return (
    <Suspense fallback={<div className="h-48 animate-pulse rounded-xl bg-zinc-100" aria-label="Loading version" />}>
      <VersionContent params={params} />
    </Suspense>
  );
}
