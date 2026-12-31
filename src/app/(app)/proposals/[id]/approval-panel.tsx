"use client";

import { useConfirm } from "@/components/confirm-dialog";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { INTAKE_STATE_EVENT, type IntakeStateDetail } from "@/lib/proposals/intake-events";
import { VERSION_STATE_LABELS } from "@/lib/proposals/status";
import type { SubmitCheck, SubmitResult } from "@/lib/versions/submission";
import type { VersionSummary } from "@/lib/versions/load";
import { parseHours } from "@/lib/metrics/effort";
import { checkSubmit, submitProposal, withdrawVersion } from "../version-actions";

const btn = "rounded-md border border-zinc-300 px-3 py-1.5 text-sm hover:bg-zinc-50 disabled:opacity-50";
const primary = "rounded-md bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-zinc-700 disabled:opacity-50";

type Msg = { tone: "ok" | "error"; text: string } | null;

function CheckList({ check, ack, setAck }: { check: SubmitCheck; ack: boolean; setAck: (v: boolean) => void }) {
  return (
    <div className="space-y-3 text-sm">
      {check.blockers.length ? (
        <div className="rounded-md border border-red-200 bg-red-50 p-3">
          <p className="font-medium text-red-900">Fix before submitting</p>
          <ul className="mt-1 list-disc space-y-1 pl-5 text-red-900">
            {check.blockers.map((b, i) => (
              <li key={i}>
                <span className="font-medium">{b.where}:</span> {b.message}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {check.reviewItems.length ? (
        <div className="rounded-md border border-amber-200 bg-amber-50 p-3">
          <p className="font-medium text-amber-900">Check these before submitting</p>
          <ul className="mt-1 list-disc space-y-1 pl-5 text-amber-900">
            {check.reviewItems.map((r, i) => (
              <li key={i}>
                <span className="font-medium">{r.section}:</span> {r.message}
                {r.text ? <span className="text-amber-800"> (“{r.text}”)</span> : null}
              </li>
            ))}
          </ul>
          {check.blockers.length === 0 ? (
            <label className="mt-2 flex items-start gap-2 text-amber-950">
              <input type="checkbox" className="mt-1" checked={ack} onChange={(e) => setAck(e.target.checked)} />
              <span>I have checked these items and the text is correct. (Recorded with the version.)</span>
            </label>
          ) : null}
        </div>
      ) : null}
      {check.warnings.length ? (
        <div className="rounded-md border border-zinc-200 bg-zinc-50 p-3 text-zinc-800">
          <p className="font-medium">The approver will be asked to acknowledge</p>
          <ul className="mt-1 list-disc space-y-1 pl-5">
            {check.warnings.map((w, i) => (
              <li key={i}>{w.message}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {!check.blockers.length && !check.reviewItems.length && !check.warnings.length ? (
        <p className="text-emerald-800">All checks passed.</p>
      ) : null}
    </div>
  );
}

export function ApprovalPanel({
  proposalId,
  isOwner,
  proposalStatus,
  canSubmit,
  versions,
  timeZone,
  initialRevision,
}: {
  proposalId: string;
  isOwner: boolean;
  proposalStatus: string;
  canSubmit: boolean;
  versions: VersionSummary[];
  timeZone: string;
  initialRevision: number;
}) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [busy, setBusy] = useState<string | null>(null);
  const ask = useConfirm();
  const [msg, setMsg] = useState<Msg>(null);
  const [check, setCheck] = useState<SubmitCheck | null>(null);
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const [ack, setAck] = useState(false);
  const [hours, setHours] = useState("");
  const [dirty, setDirty] = useState(false);
  const [revision, setRevision] = useState(initialRevision);

  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<IntakeStateDetail>).detail;
      if (d?.proposalId !== proposalId) return;
      setDirty(d.dirty);
      setRevision(d.revision);
    };
    window.addEventListener(INTAKE_STATE_EVENT, on);
    return () => window.removeEventListener(INTAKE_STATE_EVENT, on);
  }, [proposalId]);

  // A check is only valid for the intake revision it ran on.
  const [checkedRevision, setCheckedRevision] = useState<number | null>(null);
  const checkCurrent = check && checkedRevision === revision;

  const fmt = (iso: string) => new Date(iso).toLocaleString("en-GB", { timeZone, dateStyle: "medium", timeStyle: "short" });
  const open = versions.find((v) => v.state === "in_review" || v.state === "approved") ?? null;
  const sent = proposalStatus === "accepted_by_provider" || proposalStatus === "bounced";
  // While a send is in progress or unconfirmed the version can't be reopened.
  const expired = proposalStatus === "expired";
  const canReopen = open?.state === "in_review" || (open?.state === "approved" && (proposalStatus === "approved" || sent || expired));
  const lastReturned = !open && versions[0]?.state === "changes_requested" ? versions[0] : null;

  const refresh = () => startTransition(() => router.refresh());

  async function run(what: string, fn: () => Promise<SubmitResult>) {
    setBusy(what);
    setMsg(null);
    try {
      const r = await fn();
      if (r.check) {
        setCheck(r.check);
        setCheckedRevision(revision);
        setCheckedAt(Date.now());
      }
      setMsg({ tone: r.ok ? "ok" : "error", text: r.reference ? `${r.message} (reference ${r.reference})` : r.message });
      if (r.ok && what !== "check") {
        setCheck(null);
        setAck(false);
        setHours("");
      }
      return r;
    } catch {
      setMsg({ tone: "error", text: "Couldn’t reach the server. Nothing was changed; try again." });
      return null;
    } finally {
      setBusy(null);
    }
  }

  const effort = parseHours(hours);
  const blocked = !checkCurrent || check!.blockers.length > 0 || (check!.reviewItems.length > 0 && !ack) || !effort.ok;

  return (
    <section className="space-y-4 rounded-xl border border-zinc-200 bg-white p-5">
      <div>
        <h2 className="text-base font-semibold text-zinc-900">Approval</h2>
        <p className="text-sm text-zinc-500">
          Submitting freezes this exact PDF and email as a numbered version. A manager approves that version; nothing is rebuilt after approval.
        </p>
      </div>

      {open ? (
        <div className={`rounded-lg border p-4 text-sm ${open.state === "approved" ? "border-emerald-200 bg-emerald-50" : "border-sky-200 bg-sky-50"}`}>
          <p className="font-medium text-zinc-900">
            Version {open.number} · {VERSION_STATE_LABELS[open.state]}
            {open.state === "in_review" ? ` since ${fmt(open.createdAt)}` : open.decision ? ` by ${open.decision.by}, ${fmt(open.decision.at)}` : ""}
            {open.decision?.selfApproval ? " (self-approval)" : ""}
          </p>
          <p className="mt-1 text-zinc-700">
            {open.state === "in_review"
              ? isOwner
                ? "It can’t be edited while in review. To change anything, withdraw it first; that cancels the review."
                : "Waiting for a manager."
              : sent
                ? proposalStatus === "bounced"
                  ? "This version was sent but bounced. Correct the address on the version page (same PDF, new approval), or reopen it to change the proposal."
                  : "This version was sent. If something in it was wrong, reopen it: the next version is sent as a correction that replaces this one."
                : expired
                  ? "This approved version expired before it was sent (its price validity ended). Reopen it and submit a new version with new dates."
                  : proposalStatus === "approved"
                  ? "This is the approved file. To change anything, reopen it; the approval will no longer apply."
                  : "A send of this version is in progress or unconfirmed. See the version page."}
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Link href={`/proposals/${proposalId}/versions/${open.id}`} className={btn}>
              {open.state === "in_review" ? "Open version" : "Open approved version"}
            </Link>
            {open.state === "approved" ? (
              <a href={`/api/proposals/${proposalId}/versions/${open.id}/pdf?final=1`} className={primary}>
                Download final PDF
              </a>
            ) : null}
            {isOwner && canReopen ? (
              <button
                type="button"
                className={btn}
                disabled={!!busy}
                onClick={async () => {
                  const ok = await ask(
                    open.state !== "approved"
                      ? { title: "Withdraw from review to edit it?", body: "The pending review is cancelled.", confirmLabel: "Withdraw" }
                      : sent
                        ? {
                            title: "Reopen this sent proposal for a correction?",
                            body: "The client keeps the version already sent; its private link is revoked. The next version must be approved and is sent as a correction.",
                            confirmLabel: "Reopen",
                            danger: true,
                          }
                        : {
                            title: "Reopen this approved proposal?",
                            body: "The approval will no longer apply and it must be approved again.",
                            confirmLabel: "Reopen",
                          },
                  );
                  if (!ok) return;
                  setBusy("withdraw");
                  try {
                    const r = await withdrawVersion({ versionId: open.id });
                    setMsg({ tone: r.ok ? "ok" : "error", text: r.reference ? `${r.message} (reference ${r.reference})` : r.message });
                    if (r.ok || r.stale) refresh();
                  } catch {
                    setMsg({ tone: "error", text: "Couldn’t reach the server. Nothing was changed; try again." });
                  } finally {
                    setBusy(null);
                  }
                }}
              >
                {open.state !== "approved" ? "Withdraw to edit" : sent ? "Reopen to send a correction" : expired ? "Reopen to resubmit" : "Reopen for changes"}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {lastReturned?.decision ? (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
          <p className="font-medium">
            Changes requested on version {lastReturned.number} by {lastReturned.decision.by}, {fmt(lastReturned.decision.at)}
          </p>
          <p className="mt-1 whitespace-pre-wrap">{lastReturned.decision.comment}</p>
        </div>
      ) : null}

      {canSubmit && !open ? (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            <button type="button" className={btn} disabled={!!busy || dirty} onClick={() => run("check", () => checkSubmit({ proposalId }))}>
              {busy === "check" ? "Checking…" : checkCurrent ? "Check again" : "Check before submitting"}
            </button>
            <button
              type="button"
              className={primary}
              disabled={!!busy || dirty || blocked}
              onClick={async () => {
                const r = await run("submit", () =>
                  submitProposal({ proposalId, acknowledge: ack, effortMinutes: effort.ok ? effort.minutes : null }),
                );
                if (r?.ok || r?.stale) refresh();
              }}
            >
              {busy === "submit" ? "Building the PDF and submitting…" : "Submit for approval"}
            </button>
          </div>
          <label className="block max-w-xs space-y-1">
            <span className="text-sm text-zinc-800">About how long did this version take you? (hours, optional)</span>
            <input
              className="w-full rounded-md border border-zinc-300 px-2 py-1.5 text-sm"
              inputMode="decimal"
              value={hours}
              placeholder="e.g. 3 or 1.5"
              onChange={(e) => setHours(e.target.value)}
              aria-invalid={!effort.ok}
              aria-describedby="effort-help"
            />
            <span id="effort-help" className={`block text-xs ${effort.ok ? "text-zinc-500" : "text-red-700"}`}>
              {effort.ok ? "Used only for the team’s metrics, never shown to the client." : effort.message}
            </span>
          </label>
          {dirty ? <p className="text-xs text-zinc-500">Waiting for your intake changes to save.</p> : null}
          {check && !checkCurrent ? <p className="text-xs text-zinc-500">The intake changed after the check. Check again.</p> : null}
          {checkCurrent ? (
            <>
              <CheckList check={check!} ack={ack} setAck={setAck} />
              {checkedAt ? <p className="text-xs text-zinc-400">Checked on the server; submitting checks everything again.</p> : null}
            </>
          ) : null}
        </div>
      ) : null}

      {msg ? (
        <p role={msg.tone === "error" ? "alert" : "status"} className={`text-sm ${msg.tone === "error" ? "text-red-700" : "text-emerald-800"}`}>
          {msg.text}
        </p>
      ) : null}

      {versions.length ? (
        <div>
          <h3 className="text-sm font-medium text-zinc-800">Versions</h3>
          <ul className="mt-2 divide-y divide-zinc-100 rounded-lg border border-zinc-200 text-sm">
            {versions.map((v) => (
              <li key={v.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                <Link href={`/proposals/${proposalId}/versions/${v.id}`} className="font-medium text-zinc-900 hover:underline">
                  Version {v.number}
                </Link>
                <span className="text-zinc-600">
                  {VERSION_STATE_LABELS[v.state] ?? v.state} · submitted {fmt(v.createdAt)}
                  {v.decision ? ` · ${v.decision.decision === "approved" ? "approved" : "returned"} by ${v.decision.by}` : ""}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
