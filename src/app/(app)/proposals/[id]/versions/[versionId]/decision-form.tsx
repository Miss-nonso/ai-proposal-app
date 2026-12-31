"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { useStoredDraft } from "@/lib/client/stored-draft";
import { RestoredNote } from "@/components/restored-note";
import { decideVersion } from "../../../version-actions";

const btn = "rounded-md border border-zinc-300 px-3 py-2 text-sm hover:bg-zinc-50 disabled:opacity-50";
const primary = "rounded-md bg-emerald-700 px-3 py-2 text-sm font-medium text-white hover:bg-emerald-800 disabled:opacity-50";

/** Approve or request changes on this exact version (the server checks the version ID again). */
export function DecisionForm({
  versionId,
  warnings,
  selfApproval,
  selfApprovalAllowed,
}: {
  versionId: string;
  warnings: string[];
  selfApproval: boolean;
  selfApprovalAllowed: boolean;
}) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [ack, setAck] = useState(false);
  const { value: comment, set: setComment, clear: clearComment, restored } = useStoredDraft(`decision:${versionId}`, "");
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [stale, setStale] = useState(false);

  async function decide(decision: "approved" | "changes_requested") {
    setBusy(decision);
    setMsg(null);
    try {
      const r = await decideVersion({ versionId, decision, comment, acknowledgeWarnings: ack });
      setMsg({ tone: r.ok ? "ok" : "error", text: r.reference ? `${r.message} (reference ${r.reference})` : r.message });
      // A refused decision on an out-of-date screen stays visible until the manager reloads.
      if (r.stale) setStale(true);
      else if (r.ok) {
        clearComment();
        startTransition(() => router.refresh());
      }
    } catch {
      setMsg({ tone: "error", text: "Couldn’t reach the server. Nothing was changed; try again." });
    } finally {
      setBusy(null);
    }
  }

  const blockedSelf = selfApproval && !selfApprovalAllowed;

  if (stale) {
    return (
      <div className="space-y-3">
        <p role="alert" className="text-sm text-red-700">
          Nothing was recorded.{" "}
          {msg?.text && msg.text !== "stale" ? msg.text : "This version changed since the page was opened (it may have been withdrawn or decided)."}
        </p>
        <button type="button" className={btn} onClick={() => startTransition(() => router.refresh())}>
          Show the current state
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {warnings.length ? (
        <label className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
          <input type="checkbox" className="mt-1" checked={ack} onChange={(e) => setAck(e.target.checked)} />
          <span>I have read the price warnings above and approve these prices anyway.</span>
        </label>
      ) : null}
      {selfApproval ? (
        <p className="rounded-md bg-zinc-100 px-3 py-2 text-sm text-zinc-800">
          {selfApprovalAllowed
            ? "You prepared this proposal. Self-approval is switched on, so you can approve it; it will be labelled as a self-approval in the log."
            : "You prepared this proposal, so another manager must approve it. You can still request changes."}
        </p>
      ) : null}
      <button
        type="button"
        className={`${primary} w-full sm:w-auto`}
        disabled={!!busy || blockedSelf || (warnings.length > 0 && !ack)}
        onClick={() => decide("approved")}
      >
        {busy === "approved" ? "Approving…" : "Approve this version"}
      </button>
      <div className="space-y-2">
        <label htmlFor="decision-comment" className="block text-sm font-medium text-zinc-800">
          Or request changes
        </label>
        <textarea
          id="decision-comment"
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          maxLength={2000}
          rows={3}
          placeholder="What needs to change (required)"
          className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm"
        />
        {restored ? <RestoredNote what="comment" onDiscard={() => clearComment("")} /> : null}
        <button type="button" className={`${btn} w-full sm:w-auto`} disabled={!!busy || comment.trim().length < 3} onClick={() => decide("changes_requested")}>
          {busy === "changes_requested" ? "Sending back…" : "Request changes"}
        </button>
      </div>
      {msg ? (
        <p role={msg.tone === "error" ? "alert" : "status"} className={`text-sm ${msg.tone === "error" ? "text-red-700" : "text-emerald-800"}`}>
          {msg.text}
        </p>
      ) : null}
    </div>
  );
}
