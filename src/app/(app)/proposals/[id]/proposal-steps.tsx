"use client";

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import {
  INTAKE_ISSUES_EVENT,
  REVEAL_EVENT,
  readIntakeIssues,
  type IntakeIssuesDetail,
  type RevealDetail,
} from "@/lib/proposals/intake-events";
import { isStepKey, type NextAction, type StepKey } from "@/lib/proposals/steps";
import { readStoredDraft, writeStoredDraft } from "@/lib/client/stored-draft";

/**
 * The proposal page as steps. Every panel stays mounted (hidden when its step
 * isn't shown), so unsaved typing, autosave and the events between panels
 * behave exactly as they did on the single long page.
 */

const PanelVisible = createContext(true);
/** True while the panel this is rendered in is the one on screen. */
export const usePanelVisible = () => useContext(PanelVisible);

type StepDef = { key: StepKey; label: string; note?: string };

const MAIN: StepKey[] = ["files", "details", "draft", "review"];

export function ProposalSteps({
  proposalId,
  status,
  stepInAddress,
  initialStep,
  steps,
  panels,
  next,
  track,
}: {
  proposalId: string;
  /** Current proposal status: a remembered step is only reused while it hasn't changed. */
  status: string;
  /** True when the address named the step (?step=), which always wins. */
  stepInAddress: boolean;
  initialStep: StepKey;
  steps: StepDef[];
  panels: Record<StepKey, ReactNode>;
  next: NextAction;
  /** Index of the current stage on the track, or -1 for a closed proposal. */
  track: number;
}) {
  const [active, setActive] = useState<StepKey>(initialStep);
  const [issues, setIssues] = useState<IntakeIssuesDetail | null>(null);

  const rememberKey = `step:${proposalId}`;
  const go = useCallback((key: StepKey, opts?: { keepScroll?: boolean }) => {
    setActive(key);
    writeStoredDraft(rememberKey, { step: key, status });
    try {
      const url = new URL(window.location.href);
      url.searchParams.set("step", key);
      window.history.replaceState(window.history.state, "", url);
    } catch {
      /* address bar not updatable: the step still changes */
    }
    if (!opts?.keepScroll) {
      requestAnimationFrame(() => document.getElementById("proposal-steps")?.scrollIntoView({ block: "nearest" }));
    }
  }, [rememberKey, status]);

  // Coming back without ?step: reopen the step last used here, unless the status changed since.
  useEffect(() => {
    if (stepInAddress) return;
    const kept = readStoredDraft<{ step: string; status: string }>(rememberKey);
    if (kept && kept.status === status && isStepKey(kept.step) && kept.step !== initialStep) {
      const step = kept.step;
      queueMicrotask(() => go(step, { keepScroll: true }));
    }
  }, [stepInAddress, rememberKey, status, initialStep, go]);

  // Live issue counts from the intake form, for the badge on Details.
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<IntakeIssuesDetail>).detail;
      if (d?.proposalId === proposalId) setIssues(d);
    };
    window.addEventListener(INTAKE_ISSUES_EVENT, on);
    const latest = readIntakeIssues(proposalId);
    if (latest) queueMicrotask(() => setIssues(latest));
    return () => window.removeEventListener(INTAKE_ISSUES_EVENT, on);
  }, [proposalId]);

  // Another panel asks to show an element that lives in a hidden step.
  useEffect(() => {
    const on = (e: Event) => {
      const id = (e as CustomEvent<RevealDetail>).detail?.elementId;
      const el = id ? document.getElementById(id) : null;
      const holder = el?.closest<HTMLElement>("[data-step]");
      const key = holder?.dataset.step as StepKey | undefined;
      if (key) go(key, { keepScroll: true });
    };
    window.addEventListener(REVEAL_EVENT, on);
    return () => window.removeEventListener(REVEAL_EVENT, on);
  }, [go]);

  const badge = (key: StepKey): { text: string; tone: "red" | "amber" | "zinc" } | null => {
    if (key === "details" && issues) {
      if (issues.blocking) return { text: `${issues.blocking} to fix`, tone: "red" };
      if (issues.confirm) return { text: `${issues.confirm} to confirm`, tone: "amber" };
      // Nothing flagged by the form's own checks. Don't say "ready": the AI check may still find gaps.
      return null;
    }
    const note = steps.find((s) => s.key === key)?.note;
    return note ? { text: note, tone: "zinc" } : null;
  };

  const trackLabels = ["Draft", "In review", "Approved", "Sent"];

  return (
    <div className="space-y-5">
      {/* Status track + what happens next */}
      <div className="rounded-xl border border-zinc-200 bg-white">
        {track >= 0 ? (
          <ol aria-label="Progress" className="flex flex-wrap gap-x-6 gap-y-2 border-b border-zinc-100 px-4 py-3 sm:px-5">
            {trackLabels.map((label, i) => {
              const done = i < track;
              const current = i === track;
              return (
                <li key={label} className="flex items-center gap-2 text-sm" aria-current={current ? "step" : undefined}>
                  <span
                    aria-hidden
                    className={`flex h-6 w-6 items-center justify-center rounded-full text-xs font-semibold ${
                      current ? "bg-zinc-900 text-white" : done ? "bg-emerald-100 text-emerald-800" : "bg-zinc-100 text-zinc-500"
                    }`}
                  >
                    {done ? <Check /> : i + 1}
                  </span>
                  <span className={current ? "font-semibold text-zinc-900" : done ? "text-zinc-800" : "text-zinc-500"}>
                    {label}
                    {done ? <span className="sr-only"> (done)</span> : null}
                  </span>
                </li>
              );
            })}
          </ol>
        ) : null}
        {next ? (
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-5">
            <p className="flex min-w-0 flex-1 items-start gap-2 text-sm text-zinc-800">
              <span
                aria-hidden
                className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${next.tone === "attention" ? "bg-amber-500" : next.tone === "done" ? "bg-emerald-600" : "bg-indigo-600"}`}
              />
              <span>{next.text}</span>
            </p>
            {next.step !== active ? (
              <button
                type="button"
                onClick={() => go(next.step)}
                className="rounded-md bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-zinc-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-zinc-900 focus-visible:ring-offset-2"
              >
                {next.label}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Step bar */}
      <nav
        id="proposal-steps"
        aria-label="Proposal steps"
        className="sticky top-0 z-20 -mx-4 scroll-mt-0 border-b border-zinc-200 bg-zinc-50/95 px-4 py-2 backdrop-blur sm:-mx-6 sm:px-6"
      >
        <ul className="flex gap-1 overflow-x-auto pb-0.5">
          {steps.map((s) => {
            const current = s.key === active;
            const n = MAIN.indexOf(s.key);
            const b = badge(s.key);
            return (
              <li key={s.key} className={`shrink-0 ${s.key === "outcome" ? "ml-auto border-l border-zinc-200 pl-1 sm:pl-3" : ""}`}>
                <button
                  type="button"
                  id={`step-tab-${s.key}`}
                  aria-controls={`step-${s.key}`}
                  aria-current={current ? "step" : undefined}
                  onClick={() => go(s.key)}
                  className={`flex min-h-10 items-center gap-2 rounded-lg px-3 py-1.5 text-sm font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-zinc-900 ${
                    current ? "bg-zinc-900 text-white" : "text-zinc-700 hover:bg-white"
                  }`}
                >
                  {n >= 0 ? (
                    <span
                      aria-hidden
                      className={`flex h-5 w-5 items-center justify-center rounded-full text-[11px] font-semibold ${current ? "bg-white text-zinc-900" : "bg-zinc-200 text-zinc-700"}`}
                    >
                      {n + 1}
                    </span>
                  ) : null}
                  <span>{s.label}</span>
                  {b ? (
                    <span
                      className={`rounded-full px-1.5 py-0.5 text-[11px] font-semibold ${
                        current
                          ? "bg-white/15 text-white"
                          : b.tone === "red"
                            ? "bg-red-100 text-red-800"
                            : b.tone === "amber"
                              ? "bg-amber-100 text-amber-900"
                              : "bg-zinc-200/70 text-zinc-700"
                      }`}
                    >
                      {b.text}
                    </span>
                  ) : null}
                </button>
              </li>
            );
          })}
        </ul>
      </nav>

      {steps.map((s) => (
        <div
          key={s.key}
          id={`step-${s.key}`}
          data-step={s.key}
          role="region"
          aria-labelledby={`step-tab-${s.key}`}
          hidden={s.key !== active}
        >
          <PanelVisible.Provider value={s.key === active}>{panels[s.key]}</PanelVisible.Provider>
          {MAIN.includes(s.key) ? <StepFooter current={s.key} onGo={go} /> : null}
        </div>
      ))}
    </div>
  );
}

const FOOTER_LABELS: Record<string, string> = { files: "Files", details: "Details", draft: "Draft", review: "Review and send" };

function StepFooter({ current, onGo }: { current: StepKey; onGo: (k: StepKey) => void }) {
  const i = MAIN.indexOf(current);
  const prev = MAIN[i - 1];
  const nextKey = MAIN[i + 1];
  if (!prev && !nextKey) return null;
  return (
    <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-zinc-200 pt-4">
      {prev ? (
        <button type="button" onClick={() => onGo(prev)} className="rounded-md border border-zinc-300 bg-white px-3 py-1.5 text-sm text-zinc-800 hover:bg-zinc-50">
          ← {FOOTER_LABELS[prev]}
        </button>
      ) : (
        <span />
      )}
      {nextKey ? (
        <button type="button" onClick={() => onGo(nextKey)} className="rounded-md bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-zinc-700">
          Next: {FOOTER_LABELS[nextKey]} →
        </button>
      ) : null}
    </div>
  );
}

function Check() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M5 12.5l4.5 4.5L19 7.5" />
    </svg>
  );
}
