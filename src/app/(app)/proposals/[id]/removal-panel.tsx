"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { useConfirm } from "@/components/confirm-dialog";
import { REMOVAL_BLOCKED_STATUSES, REMOVAL_DAYS, type RemovalRequest } from "@/lib/proposals/removal";
import { cancelRemovalRequest, decideRemoval, removeProposal, requestRemoval } from "../removal-actions";

const field = "w-full rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-sm";
const secondary = "rounded-md border border-zinc-300 px-3 py-1.5 text-sm hover:bg-zinc-50 disabled:opacity-50";
const danger = "rounded-md bg-red-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-800 disabled:opacity-50";

type R = { ok: boolean; message: string; reference?: string; stale?: boolean };

function useRun() {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const inFlight = useRef(false);
  async function run(fn: () => Promise<R>, after?: (r: R) => void, goTo?: string) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setMsg(null);
    try {
      const r = await fn();
      setMsg({ ok: r.ok, text: r.reference ? `${r.message} (reference ${r.reference})` : r.message });
      after?.(r);
      // A removed proposal is hidden: go to the Removals page instead of refreshing into "Not found".
      if (r.ok && goTo) router.push(goTo);
      else if (r.ok || r.stale) startTransition(() => router.refresh());
    } catch {
      setMsg({ ok: false, text: "Couldn’t reach the server. Reload the page to see whether anything changed." });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  return { busy, msg, run };
}

function when(iso: string, timeZone: string) {
  return new Date(iso).toLocaleString("en-GB", { timeZone, dateStyle: "medium", timeStyle: "short" });
}

/** Banner shown at the top of the proposal while a removal request waits. */
export function RemovalRequestBanner({ request, timeZone }: { request: RemovalRequest; timeZone: string }) {
  return (
    <div role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
      <strong>Removal requested</strong> by {request.requestedByName} on {when(request.requestedAt, timeZone)}: “{request.reason}”. Waiting for an
      admin. Details on the Activity tab.
    </div>
  );
}

export function RemovalPanel(props: {
  proposalId: string;
  reference: string;
  status: string;
  request: RemovalRequest | null;
  userId: string;
  isAdmin: boolean;
  timeZone: string;
}) {
  const { proposalId, reference, status, request, userId, isAdmin, timeZone } = props;
  const ask = useConfirm();
  const { busy, msg, run } = useRun();
  const [text, setText] = useState("");
  const blocked = REMOVAL_BLOCKED_STATUSES.includes(status);
  const consequences = `It disappears from the register, lists and exports; its private link stops; a pending review or approval is cancelled and nothing can be sent. An admin can restore it for ${REMOVAL_DAYS} days, then it is deleted permanently (the activity log keeps its entries).`;

  return (
    <section aria-labelledby="removal-h" className="space-y-3 rounded-xl border border-zinc-200 bg-white p-4">
      <div>
        <h2 id="removal-h" className="text-base font-semibold text-zinc-900">
          Remove this proposal
        </h2>
        <p className="mt-1 text-sm text-zinc-600">
          For a proposal made by mistake or that must be taken out. {isAdmin ? "You can remove it directly." : "An admin approves the removal."}
        </p>
      </div>

      {request ? (
        <div className="space-y-3">
          <p className="text-sm text-zinc-800">
            Requested by <strong>{request.requestedByName}</strong> on {when(request.requestedAt, timeZone)}: “{request.reason}”
          </p>
          {isAdmin ? (
            <div className="space-y-2">
              <label className="block text-xs font-medium text-zinc-600" htmlFor="removal-note">
                Note (needed to refuse; shown to the requester)
              </label>
              <textarea id="removal-note" className={field} rows={2} maxLength={500} value={text} onChange={(e) => setText(e.target.value)} />
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className={danger}
                  disabled={busy || blocked}
                  onClick={async () => {
                    if (!(await ask({ title: `Remove ${reference}?`, body: consequences, confirmLabel: "Remove", danger: true }))) return;
                    await run(() => decideRemoval({ proposalId, approve: true, note: text }), (r) => r.ok && setText(""), `/admin/removals?removed=${encodeURIComponent(reference)}`);
                  }}
                >
                  Approve removal
                </button>
                <button
                  type="button"
                  className={secondary}
                  disabled={busy}
                  onClick={() => run(() => decideRemoval({ proposalId, approve: false, note: text }), (r) => r.ok && setText(""))}
                >
                  Refuse
                </button>
              </div>
            </div>
          ) : request.requestedById === userId ? (
            <button type="button" className={secondary} disabled={busy} onClick={() => run(() => cancelRemovalRequest({ proposalId }))}>
              Cancel my request
            </button>
          ) : (
            <p className="text-sm text-zinc-600">Waiting for an admin.</p>
          )}
        </div>
      ) : (
        <form
          className="space-y-2"
          onSubmit={async (e) => {
            e.preventDefault();
            if (isAdmin) {
              if (!(await ask({ title: `Remove ${reference}?`, body: consequences, confirmLabel: "Remove", danger: true }))) return;
              await run(() => removeProposal({ proposalId, reason: text }), (r) => r.ok && setText(""), `/admin/removals?removed=${encodeURIComponent(reference)}`);
            } else {
              await run(() => requestRemoval({ proposalId, reason: text }), (r) => r.ok && setText(""));
            }
          }}
        >
          <label className="block text-xs font-medium text-zinc-600" htmlFor="removal-reason">
            Reason (kept in the activity log)
          </label>
          <textarea
            id="removal-reason"
            className={field}
            rows={2}
            maxLength={500}
            required
            minLength={3}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="e.g. Created by mistake; duplicate of PRO-2027-0012"
          />
          <button type="submit" className={isAdmin ? danger : secondary} disabled={busy || blocked || text.trim().length < 3}>
            {isAdmin ? "Remove proposal" : "Ask an admin to remove it"}
          </button>
        </form>
      )}
      {blocked ? <p className="text-sm text-amber-900">A send is in progress or unconfirmed. Resolve it before removing the proposal.</p> : null}
      {msg ? (
        <p role={msg.ok ? "status" : "alert"} className={`text-sm ${msg.ok ? "text-emerald-800" : "text-red-700"}`}>
          {msg.text}
        </p>
      ) : null}
    </section>
  );
}
