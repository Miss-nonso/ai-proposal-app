"use client";

import { useActionState } from "react";
import { FAILURE_SWITCH_MAX_MINUTES, FAILURE_TARGET_LABELS, FAILURE_TARGETS } from "@/lib/failure-switch";
import { setFailureSwitch, type ActionResult } from "./actions";

const HINTS: Record<string, string> = {
  ai: "Intake checks, drafts and section rewrites fail before calling the AI (nothing is charged).",
  pdf: "Submitting for approval and the draft preview fail before a PDF is built.",
  approval: "Approve and Request changes fail; the version stays in review.",
  logging: "Every logged action fails and changes nothing (state and log are one transaction). Sign-in still works.",
  email: "Test sends fail before the mail server is contacted. Nothing goes out; the send can be tried again. Real client sends are not affected.",
  email_unconfirmed:
    "The email REALLY goes out, then the app forgets the outcome (as if the server died). Within about 15 minutes it is marked “not confirmed” and a manager must check the Sent folder. Test sends only; real client sends are not affected.",
};

export function FailureSwitchForm({ active, targets, until }: { active: boolean; targets: string[]; until: string | null }) {
  const [state, action, pending] = useActionState<ActionResult, FormData>(setFailureSwitch, {});

  return (
    <form action={action} className="space-y-4">
      {active ? (
        <p role="status" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900">
          On until {until}: {targets.map((t) => FAILURE_TARGET_LABELS[t] ?? t).join(", ")}.
        </p>
      ) : (
        <p className="text-sm text-zinc-600">Off. Nothing fails on purpose.</p>
      )}
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium text-zinc-800">Make these fail</legend>
        {FAILURE_TARGETS.map((t) => (
          <label key={t} className="flex items-start gap-2 text-sm text-zinc-800">
            <input type="checkbox" name="targets" value={t} defaultChecked={targets.includes(t)} className="mt-0.5 h-4 w-4 rounded border-zinc-300" />
            <span>
              <span className="font-medium">{FAILURE_TARGET_LABELS[t]}</span>
              <span className="block text-xs text-zinc-500">{HINTS[t]}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-sm text-zinc-800">
          <span className="block text-xs font-medium text-zinc-600">For (minutes)</span>
          <select name="minutes" defaultValue={String(FAILURE_SWITCH_MAX_MINUTES)} className="rounded-md border border-zinc-300 px-2 py-1.5 text-sm">
            {[1, 2, 5, 10, 15].map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </label>
        <button
          type="submit"
          name="intent"
          value="on"
          disabled={pending}
          className="rounded-md bg-red-700 px-3 py-2 text-sm font-medium text-white hover:bg-red-800 disabled:opacity-50"
        >
          {active ? "Update and restart timer" : "Turn on"}
        </button>
        {active ? (
          <button
            type="submit"
            name="intent"
            value="off"
            disabled={pending}
            className="rounded-md border border-zinc-300 px-3 py-2 text-sm hover:bg-zinc-50 disabled:opacity-50"
          >
            Turn off now
          </button>
        ) : null}
      </div>
      {state.error ? (
        <p role="alert" className="text-sm text-red-700">
          {state.error}
          {state.reference ? ` (reference ${state.reference})` : ""}
        </p>
      ) : state.ok ? (
        <p role="status" className="text-sm text-emerald-800">
          Saved and logged.
        </p>
      ) : null}
    </form>
  );
}
