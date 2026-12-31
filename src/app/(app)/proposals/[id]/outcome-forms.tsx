"use client";

import { useConfirm } from "@/components/confirm-dialog";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { useStoredDraft } from "@/lib/client/stored-draft";
import { RestoredNote } from "@/components/restored-note";
import { OUTCOME_LABELS, OUTCOMES, outcomeProblem, reasonsFor, type Outcome } from "@/lib/proposals/outcome";
import { reassignProposal, setFollowUp, setOutcome } from "../outcome-actions";

const field = "w-full rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-sm";
const labelCls = "block text-xs font-medium text-zinc-600";
const primary = "rounded-md bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-zinc-700 disabled:opacity-50";
const secondary = "rounded-md border border-zinc-300 px-3 py-1.5 text-sm hover:bg-zinc-50 disabled:opacity-50";

type R = { ok: boolean; message: string; reference?: string; stale?: boolean };
type Msg = { tone: "ok" | "error"; text: string } | null;

function useAction() {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const inFlight = useRef(false);
  async function run(fn: () => Promise<R>): Promise<R | null> {
    if (inFlight.current) return null;
    inFlight.current = true;
    setBusy(true);
    setMsg(null);
    try {
      const r = await fn();
      setMsg({ tone: r.ok ? "ok" : "error", text: r.reference ? `${r.message} (reference ${r.reference})` : r.message });
      if (r.ok || r.stale) startTransition(() => router.refresh());
      return r;
    } catch {
      setMsg({ tone: "error", text: "Couldn’t reach the server. Reload the page to see whether anything changed." });
      return null;
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  return { busy, msg, setMsg, run };
}

function Message({ msg }: { msg: Msg }) {
  if (!msg) return null;
  return (
    <p role={msg.tone === "error" ? "alert" : "status"} className={`text-sm ${msg.tone === "error" ? "text-red-700" : "text-emerald-800"}`}>
      {msg.text}
    </p>
  );
}

export function OutcomeForm({
  proposalId,
  current,
}: {
  proposalId: string;
  current: { outcome: Outcome | null; reason: string | null; note: string };
}) {
  // Unsaved choices survive a refresh; cleared once saved.
  const { value: form, set: setForm, clear: clearForm, restored } = useStoredDraft<{ outcome: Outcome | ""; reason: string; note: string }>(`outcome:${proposalId}`, {
    outcome: current.outcome ?? "",
    reason: current.reason ?? "",
    note: current.note,
  });
  const { outcome, reason, note } = form;
  const setOutcomeValue = (o: Outcome) => setForm((f) => ({ ...f, outcome: o }));
  const setReason = (r: string) => setForm((f) => ({ ...f, reason: r }));
  const setNote = (n: string) => setForm((f) => ({ ...f, note: n }));
  const { busy, msg, setMsg, run } = useAction();
  const ask = useConfirm();
  const reasons = reasonsFor(outcome);

  return (
    <form
      className="space-y-3"
      onSubmit={async (e) => {
        e.preventDefault();
        const problem = outcomeProblem({ outcome, reason, note });
        if (problem) {
          setMsg({ tone: "error", text: problem });
          return;
        }
        if (
          current.outcome &&
          current.outcome !== outcome &&
          !(await ask({
            title: `Change the outcome from ${OUTCOME_LABELS[current.outcome]} to ${OUTCOME_LABELS[outcome as Outcome]}?`,
            body: "The change is logged with the previous outcome.",
            confirmLabel: "Change outcome",
          }))
        ) {
          return;
        }
        const r = await run(() => setOutcome({ proposalId, outcome: outcome as Outcome, reason: outcome === "won" ? "" : reason, note }));
        if (r?.ok) clearForm();
      }}
    >
      <fieldset>
        <legend className={labelCls}>Outcome</legend>
        <div className="mt-1 flex flex-wrap gap-3">
          {OUTCOMES.map((o) => (
            <label key={o} className="flex items-center gap-1.5 text-sm text-zinc-800">
              <input
                type="radio"
                name="outcome"
                value={o}
                checked={outcome === o}
                onChange={() => {
                  setOutcomeValue(o);
                  setReason("");
                }}
                className="h-4 w-4"
              />
              {OUTCOME_LABELS[o]}
            </label>
          ))}
        </div>
      </fieldset>
      {reasons.length ? (
        <div>
          <label htmlFor="o-reason" className={labelCls}>
            {outcome === "lost" ? "Why was it lost?" : "Why no response?"}
          </label>
          <select id="o-reason" value={reason} onChange={(e) => setReason(e.target.value)} className={field}>
            <option value="">Choose a reason</option>
            {reasons.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </select>
        </div>
      ) : null}
      <div>
        <label htmlFor="o-note" className={labelCls}>
          Note (internal, optional{reason === "other" ? "; required for “other”" : ""})
        </label>
        <textarea id="o-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} rows={2} className={field} />
      </div>
      <button type="submit" disabled={busy || !outcome} className={primary}>
        {busy ? "Saving…" : current.outcome ? "Save change" : "Save outcome"}
      </button>
      {restored ? <RestoredNote onDiscard={() => clearForm({ outcome: current.outcome ?? "", reason: current.reason ?? "", note: current.note })} /> : null}
      <Message msg={msg} />
    </form>
  );
}

export function FollowUpForm({ proposalId, current, today, max }: { proposalId: string; current: string | null; today: string; max: string }) {
  const [date, setDate] = useState(current ?? "");
  const { busy, msg, run } = useAction();
  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        void run(() => setFollowUp({ proposalId, date }));
      }}
    >
      <label htmlFor="f-date" className={labelCls}>
        Next follow-up
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <input id="f-date" type="date" value={date} min={today} max={max} onChange={(e) => setDate(e.target.value)} className={`${field} w-auto`} />
        <button type="submit" disabled={busy || !date || date === current} className={primary}>
          {busy ? "Saving…" : "Save date"}
        </button>
        {current ? (
          <button type="button" disabled={busy} className={secondary} onClick={() => void run(() => setFollowUp({ proposalId, date: "" }))}>
            Clear
          </button>
        ) : null}
      </div>
      <Message msg={msg} />
    </form>
  );
}

export function ReassignForm({ proposalId, people }: { proposalId: string; people: Array<{ id: string; name: string }> }) {
  const { value: form, set: setForm, clear: clearForm } = useStoredDraft(`reassign:${proposalId}`, { to: "", note: "" });
  const { to, note } = form;
  const setTo = (v: string) => setForm((f) => ({ ...f, to: v }));
  const setNote = (v: string) => setForm((f) => ({ ...f, note: v }));
  const { busy, msg, run } = useAction();
  const ask = useConfirm();
  if (!people.length) return <p className="text-sm text-zinc-500">No other active salesperson to reassign to.</p>;
  return (
    <form
      className="space-y-2"
      onSubmit={async (e) => {
        e.preventDefault();
        const name = people.find((p) => p.id === to)?.name ?? "them";
        const ok = await ask({
          title: `Reassign this proposal to ${name}?`,
          body: "They become the owner and are alerted. Frozen versions don’t change. This is logged.",
          confirmLabel: "Reassign",
        });
        if (!ok) return;
        const r = await run(() => reassignProposal({ proposalId, to, note }));
        if (r?.ok) clearForm();
      }}
    >
      <div className="grid gap-2 sm:grid-cols-2">
        <div>
          <label htmlFor="ra-to" className={labelCls}>
            New owner
          </label>
          <select id="ra-to" value={to} onChange={(e) => setTo(e.target.value)} className={field}>
            <option value="">Choose a salesperson</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="ra-note" className={labelCls}>
            Note (optional)
          </label>
          <input id="ra-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} className={field} />
        </div>
      </div>
      <button type="submit" disabled={busy || !to} className={secondary}>
        {busy ? "Reassigning…" : "Reassign"}
      </button>
      <Message msg={msg} />
    </form>
  );
}
