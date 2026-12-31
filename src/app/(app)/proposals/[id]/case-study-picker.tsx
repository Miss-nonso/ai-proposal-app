"use client";

import { useRouter } from "next/navigation";
import { useState, useSyncExternalStore, useTransition } from "react";
import { MAX_CASE_STUDIES } from "@/lib/content/case-studies";
import type { CaseStudyOption } from "@/lib/proposals/load-case-studies";
import { setProposalCaseStudies } from "../actions";

/**
 * Chooses up to 3 cleared case studies for the proposal. Each change is saved
 * straight away (and logged); it waits while other edits are still saving, so
 * the two never overwrite each other.
 */
export function CaseStudyPicker(props: {
  proposalId: string;
  canEdit: boolean;
  options: CaseStudyOption[];
  chosenIds: string[];
  /** Other edits not saved yet: changing the choice waits for them. */
  waiting: boolean;
  getRevision: () => number;
  onSaved: (revision: number, ids: string[]) => void;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [, startTransition] = useTransition();
  // False in the server HTML and until React takes over: a click before then would tick the box without saving.
  const hydrated = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  const { options, chosenIds, canEdit } = props;
  const known = new Set(options.map((o) => o.id));
  const unavailable = chosenIds.filter((id) => !known.has(id));

  async function save(ids: string[]) {
    setBusy(true);
    setMessage(null);
    try {
      const r = await setProposalCaseStudies({ proposalId: props.proposalId, expectedRevision: props.getRevision(), ids });
      switch (r.status) {
        case "saved":
          props.onSaved(r.revision, ids);
          setMessage({ ok: true, text: ids.length ? "Saved. Printed under “Relevant experience”." : "Saved. No case studies will be printed." });
          startTransition(() => router.refresh());
          break;
        case "stale":
          setMessage({ ok: false, text: "The proposal changed in another tab or by someone else. Reload the page, then choose again." });
          break;
        case "signed_out":
          setMessage({ ok: false, text: "You are signed out. Sign in again, then retry." });
          break;
        case "forbidden":
        case "invalid":
          setMessage({ ok: false, text: r.message });
          break;
        case "error":
          setMessage({ ok: false, text: `${r.message} (reference ${r.reference})` });
          break;
      }
    } catch {
      setMessage({ ok: false, text: "Couldn’t reach the server. Nothing was changed; try again." });
    } finally {
      setBusy(false);
    }
  }

  const toggle = (id: string, on: boolean) => {
    const next = on ? [...chosenIds, id] : chosenIds.filter((x) => x !== id);
    void save(next);
  };
  const disabled = !canEdit || !hydrated || busy || props.waiting;
  const full = chosenIds.length >= MAX_CASE_STUDIES;

  if (!canEdit) {
    const chosen = options.filter((o) => chosenIds.includes(o.id));
    return chosen.length || unavailable.length ? (
      <ul className="list-disc space-y-1 pl-5 text-sm text-zinc-800">
        {chosen.map((o) => (
          <li key={o.id}>{o.title}</li>
        ))}
        {unavailable.length ? <li className="text-amber-900">{unavailable.length} retired or no longer cleared</li> : null}
      </ul>
    ) : (
      <p className="text-sm text-zinc-500">None chosen.</p>
    );
  }

  return (
    <div className="space-y-3">
      {options.length === 0 ? (
        <p className="text-sm text-zinc-500">No case studies are cleared for client use yet. An admin adds them in the Content library.</p>
      ) : (
        <ul className="space-y-2">
          {options.map((o) => {
            const on = chosenIds.includes(o.id);
            return (
              <li key={o.id}>
                <label className={`flex items-start gap-3 rounded-lg border px-3 py-2 ${on ? "border-zinc-400 bg-zinc-50" : "border-zinc-200"}`}>
                  <input
                    type="checkbox"
                    className="mt-1 h-4 w-4"
                    checked={on}
                    disabled={disabled || (!on && full)}
                    onChange={(e) => toggle(o.id, e.target.checked)}
                  />
                  <span className="min-w-0 text-sm">
                    <span className="block font-medium text-zinc-900">{o.title}</span>
                    {o.client_label ? <span className="block text-zinc-500">{o.client_label}</span> : null}
                    <span className="block text-zinc-600">{o.summary}</span>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
      {unavailable.length ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <span>
            {unavailable.length === 1 ? "A chosen case study was" : `${unavailable.length} chosen case studies were`} retired or no longer cleared. Remove{" "}
            {unavailable.length === 1 ? "it" : "them"} before submitting.
          </span>
          <button
            type="button"
            className="rounded-md border border-amber-300 bg-white px-2.5 py-1 text-sm hover:bg-amber-100 disabled:opacity-50"
            disabled={disabled}
            onClick={() => void save(chosenIds.filter((id) => known.has(id)))}
          >
            Remove
          </button>
        </div>
      ) : null}
      <p className="text-xs text-zinc-500" aria-live="polite">
        {busy
          ? "Saving…"
          : props.waiting
            ? "Waiting for your other changes to save…"
            : `${chosenIds.length} of ${MAX_CASE_STUDIES} chosen.`}{" "}
        {message ? <span className={message.ok ? "text-emerald-800" : "text-red-700"}>{message.text}</span> : null}
      </p>
    </div>
  );
}
