"use client";

import { useRouter } from "next/navigation";
import { Fragment, useEffect, useState, useTransition, type ReactNode } from "react";
import type { Block, Flag, StoredFinding } from "@/lib/ai/schemas";
import { INTAKE_STATE_EVENT, type IntakeStateDetail } from "@/lib/proposals/intake-events";
import type { AiState } from "@/lib/proposals/load-ai";
import { analyseIntake, decideFinding, generateDraft } from "../ai-actions";

const KIND_LABEL: Record<StoredFinding["kind"], { label: string; cls: string }> = {
  missing: { label: "Missing", cls: "bg-red-100 text-red-800" },
  vague: { label: "Vague", cls: "bg-amber-100 text-amber-800" },
  mismatch: { label: "Mismatch", cls: "bg-orange-100 text-orange-800" },
  conflict: { label: "Conflict", cls: "bg-purple-100 text-purple-800" },
  question: { label: "Question", cls: "bg-sky-100 text-sky-800" },
};

const DECISIONS: Record<StoredFinding["kind"], { value: string; label: string }[]> = {
  missing: [
    { value: "fixed", label: "Fixed in the intake" },
    { value: "accept_gap", label: "Leave as a marked gap" },
  ],
  vague: [
    { value: "fixed", label: "Fixed" },
    { value: "accept", label: "Keep as written" },
  ],
  mismatch: [
    { value: "proceed", label: "Proceed as is" },
    { value: "adjust", label: "I’ll adjust the intake" },
  ],
  conflict: [
    { value: "use_notes", label: "Use the intake" },
    { value: "use_file", label: "Use the file" },
  ],
  question: [
    { value: "noted", label: "Noted" },
    { value: "fixed", label: "Answered in the intake" },
  ],
};

const DECISION_LABEL: Record<string, string> = Object.fromEntries(
  Object.values(DECISIONS)
    .flat()
    .map((d) => [d.value, d.label]),
);

function usd(micro: number) {
  return `$${(micro / 1_000_000).toFixed(2)}`;
}

function Bold({ text }: { text: string }) {
  const parts = text.split("**");
  return (
    <>
      {parts.map((p, i) => (i % 2 === 1 ? <strong key={i}>{p}</strong> : <Fragment key={i}>{p}</Fragment>))}
    </>
  );
}

function Blocks({ blocks }: { blocks: Block[] }) {
  return (
    <div className="space-y-3 text-sm leading-relaxed text-zinc-800">
      {blocks.map((b, i) =>
        b.type === "paragraph" ? (
          <p key={i} className="whitespace-pre-line">
            <Bold text={b.text} />
          </p>
        ) : (
          <ul key={i} className="list-disc space-y-1 pl-5">
            {b.items.map((it, j) => (
              <li key={j}>
                <Bold text={it} />
              </li>
            ))}
          </ul>
        ),
      )}
    </div>
  );
}

function FlagList({ flags }: { flags: Flag[] }) {
  if (!flags.length) return null;
  return (
    <ul className="space-y-1">
      {flags.map((f, i) => (
        <li
          key={i}
          className={`rounded-md px-2 py-1 text-xs ${f.severity === "blocked" ? "bg-red-50 text-red-900" : "bg-amber-50 text-amber-900"}`}
        >
          <span className="font-semibold">{f.severity === "blocked" ? "Blocked" : "Review"}:</span>{" "}
          {f.kind !== "markup" ? <span className="font-mono">“{f.text}”</span> : null} {f.message}
        </li>
      ))}
    </ul>
  );
}

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(since);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return <>{Math.max(0, Math.round((now - since) / 1000))} s</>;
}

export function AiPanel({
  proposalId,
  canEdit,
  initialRevision,
  state,
  timeZone,
}: {
  proposalId: string;
  canEdit: boolean;
  initialRevision: number;
  state: AiState;
  timeZone: string;
}) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [intake, setIntake] = useState<{ revision: number; dirty: boolean; problem: boolean }>({
    revision: initialRevision,
    dirty: false,
    problem: false,
  });
  const [busy, setBusy] = useState<{ what: "analysis" | "draft" | "decision"; since: number } | null>(null);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  useEffect(() => {
    const onState = (e: Event) => {
      const d = (e as CustomEvent<IntakeStateDetail>).detail;
      if (d?.proposalId === proposalId) setIntake({ revision: d.revision, dirty: d.dirty, problem: d.problem });
    };
    window.addEventListener(INTAKE_STATE_EVENT, onState);
    return () => window.removeEventListener(INTAKE_STATE_EVENT, onState);
  }, [proposalId]);

  const { usage, analysis, draft } = state;
  const fmt = (iso: string) => new Date(iso).toLocaleString("en-GB", { timeZone, dateStyle: "medium", timeStyle: "short" });
  const refresh = () => startTransition(() => router.refresh());

  async function run(what: "analysis" | "draft") {
    setMessage(null);
    setBusy({ what, since: Date.now() });
    try {
      const fn = what === "analysis" ? analyseIntake : generateDraft;
      const res = await fn({ proposalId, expectedRevision: intake.revision });
      setMessage(
        res.ok
          ? { tone: "ok", text: res.message }
          : { tone: "error", text: res.reference ? `${res.message} (reference ${res.reference})` : res.message },
      );
    } catch {
      setMessage({ tone: "error", text: "Couldn’t reach the server. Nothing was changed; try again." });
    } finally {
      setBusy(null);
      refresh();
    }
  }

  async function decide(f: StoredFinding, decision: string) {
    if (!analysis) return;
    setMessage(null);
    setBusy({ what: "decision", since: 0 });
    try {
      const res = await decideFinding({ analysisId: analysis.id, findingId: f.id, decision });
      if (!res.ok) setMessage({ tone: "error", text: res.reference ? `${res.message} (reference ${res.reference})` : res.message });
    } catch {
      setMessage({ tone: "error", text: "Couldn’t reach the server. Try again." });
    } finally {
      setBusy(null);
      refresh();
    }
  }

  const openBlocking = analysis ? analysis.findings.filter((f) => f.blocking && !analysis.decisions[f.id]).length : 0;
  const capLeft = usage.cap_micro_usd - usage.spent_micro_usd;
  const notReady = intake.dirty
    ? "Waiting for your intake changes to save."
    : intake.problem
      ? "Fix the saving problem shown above first."
      : null;
  const draftBlockReason =
    notReady ??
    (!analysis
      ? "Check the intake first."
      : openBlocking > 0
        ? `Decide the ${openBlocking} item${openBlocking === 1 ? "" : "s"} marked “needs a decision” first.`
        : usage.drafts_used >= usage.drafts_limit
          ? `Today’s limit of ${usage.drafts_limit} drafts for this proposal is reached.`
          : capLeft <= 0
            ? "Today’s AI spending limit is reached."
            : null);
  const analysisBlockReason =
    notReady ?? (usage.analyses_used >= usage.analyses_limit ? `Today’s limit of ${usage.analyses_limit} checks for this proposal is reached.` : null);
  const analysisOutdated = analysis && analysis.intakeRevision < intake.revision;
  const draftOutdated = draft && draft.intakeRevision < intake.revision;

  const sortedFindings = analysis
    ? [...analysis.findings].sort((a, b) => Number(b.blocking) - Number(a.blocking))
    : [];

  return (
    <section id="ai" tabIndex={-1} className="space-y-5 rounded-xl border border-zinc-200 bg-white p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-zinc-900">AI drafting</h2>
          <p className="mt-0.5 text-sm text-zinc-500">
            The AI writes prose only. Prices, dates, names in the header and terms are printed from your saved data. The
            client’s email, internal notes and internal files are never sent to the AI.
          </p>
        </div>
        <p className="text-xs text-zinc-500">
          Today: {usd(usage.spent_micro_usd)} of {usd(usage.cap_micro_usd)} · drafts {usage.drafts_used}/{usage.drafts_limit} · checks{" "}
          {usage.analyses_used}/{usage.analyses_limit}
        </p>
      </div>

      {/* Step 1 — intake check */}
      <div className="space-y-3 rounded-lg border border-zinc-200 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-zinc-900">1. Check the intake</h3>
            {analysis ? (
              <p className="text-xs text-zinc-500">
                Checked {fmt(analysis.createdAt)} (intake revision {analysis.intakeRevision})
                {analysis.usedAi ? "" : " — code checks only, no AI call"}
                {analysisOutdated ? " · the intake has changed since; check again to include your edits" : ""}
              </p>
            ) : (
              <p className="text-xs text-zinc-500">Finds missing, vague or conflicting information before anything is written.</p>
            )}
          </div>
          {canEdit ? (
            <button
              type="button"
              onClick={() => run("analysis")}
              disabled={!!busy || !!analysisBlockReason}
              title={analysisBlockReason ?? undefined}
              className="rounded-md bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-zinc-700 disabled:opacity-50"
            >
              {analysis ? "Check again" : "Check intake"}
            </button>
          ) : null}
        </div>
        {busy?.what === "analysis" ? (
          <p className="text-sm text-zinc-600" aria-live="polite">
            Checking the intake… <Elapsed since={busy.since} /> (usually under 30 s)
          </p>
        ) : null}
        {canEdit && analysisBlockReason && !busy ? <p className="text-xs text-zinc-500">{analysisBlockReason}</p> : null}

        {analysis?.summary ? <p className="text-sm text-zinc-700">{analysis.summary}</p> : null}
        {analysis && sortedFindings.length === 0 ? <p className="text-sm text-emerald-700">No issues found.</p> : null}
        <ul className="space-y-2">
          {sortedFindings.map((f) => {
            const decided = analysis!.decisions[f.id];
            const k = KIND_LABEL[f.kind];
            return (
              <li key={f.id} className={`rounded-lg border p-3 ${f.blocking && !decided ? "border-red-200 bg-red-50/40" : "border-zinc-200"}`}>
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${k.cls}`}>{k.label}</span>
                  {f.blocking && !decided ? (
                    <span className="rounded bg-red-600 px-1.5 py-0.5 text-[11px] font-semibold text-white">Needs a decision</span>
                  ) : null}
                  <span className="text-sm font-medium text-zinc-900">{f.title}</span>
                </div>
                {f.detail ? <p className="mt-1 text-sm text-zinc-700">{f.detail}</p> : null}
                {f.quote ? (
                  <p className="mt-1 text-xs text-zinc-600">
                    {f.file_name ? `${f.file_name}: ` : ""}“{f.quote}”{" "}
                    {f.quote_verified === false ? (
                      <span className="font-semibold text-amber-800">(quote not found in the file — check it)</span>
                    ) : f.quote_verified ? (
                      <span className="text-emerald-700">(found in the file)</span>
                    ) : null}
                  </p>
                ) : null}
                {f.question_for_client ? <p className="mt-1 text-xs text-sky-800">Ask the client: {f.question_for_client}</p> : null}
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  {decided ? (
                    <span className="text-xs text-emerald-800">Decided: {DECISION_LABEL[decided.decision] ?? decided.decision}</span>
                  ) : null}
                  {canEdit
                    ? DECISIONS[f.kind].map((d) => (
                        <button
                          key={d.value}
                          type="button"
                          disabled={!!busy || decided?.decision === d.value}
                          onClick={() => decide(f, d.value)}
                          className="rounded-md border border-zinc-300 px-2 py-1 text-xs hover:bg-zinc-50 disabled:opacity-50"
                        >
                          {d.label}
                        </button>
                      ))
                    : null}
                </div>
              </li>
            );
          })}
        </ul>
      </div>

      {/* Step 2 — draft */}
      <div className="space-y-3 rounded-lg border border-zinc-200 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-zinc-900">2. Write the draft</h3>
            <p className="text-xs text-zinc-500">A new draft never replaces your previous one; the newest is shown.</p>
          </div>
          {canEdit ? (
            <button
              type="button"
              onClick={() => run("draft")}
              disabled={!!busy || !!draftBlockReason}
              title={draftBlockReason ?? undefined}
              className="rounded-md bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-zinc-700 disabled:opacity-50"
            >
              {draft ? "Generate new draft" : "Generate draft"}
            </button>
          ) : null}
        </div>
        {busy?.what === "draft" ? (
          <p className="text-sm text-zinc-600" aria-live="polite">
            Writing the draft… <Elapsed since={busy.since} /> (usually under a minute)
          </p>
        ) : null}
        {canEdit && draftBlockReason && !busy ? <p className="text-xs text-zinc-500">{draftBlockReason}</p> : null}
      </div>

      {message ? (
        <p role={message.tone === "error" ? "alert" : "status"} className={`text-sm ${message.tone === "error" ? "text-red-700" : "text-emerald-800"}`}>
          {message.text}
        </p>
      ) : null}

      {draft ? <DraftView draft={draft} outdated={!!draftOutdated} fmt={fmt} /> : null}
    </section>
  );
}

function DraftView({ draft, outdated, fmt }: { draft: NonNullable<AiState["draft"]>; outdated: boolean; fmt: (iso: string) => string }) {
  return (
    <div className="space-y-4 border-t border-zinc-100 pt-4">
      <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-500">
        <span className="font-semibold text-zinc-800">Draft {draft.number}</span>
        <span>· {fmt(draft.createdAt)}</span>
        <span>· intake revision {draft.intakeRevision}</span>
        <span>· {draft.model}</span>
        <span>· {(draft.durationMs / 1000).toFixed(0)} s</span>
        <span>· {usd(draft.costMicroUsd)}</span>
        <span className={`rounded px-1.5 py-0.5 font-semibold ${draft.blockedFlags ? "bg-red-100 text-red-800" : "bg-zinc-100 text-zinc-700"}`}>
          {draft.blockedFlags} blocked
        </span>
        <span className={`rounded px-1.5 py-0.5 font-semibold ${draft.reviewFlags ? "bg-amber-100 text-amber-800" : "bg-zinc-100 text-zinc-700"}`}>
          {draft.reviewFlags} to review
        </span>
      </div>
      {outdated ? (
        <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900">The intake changed after this draft was written. Generate a new draft to include the changes.</p>
      ) : null}
      {draft.notes.length ? (
        <ul className="list-disc space-y-1 rounded-md bg-zinc-50 py-2 pl-8 pr-3 text-xs text-zinc-700">
          {draft.notes.map((n, i) => (
            <li key={i}>{n}</li>
          ))}
        </ul>
      ) : null}

      {draft.sections.map((s) => (
        <Section key={s.key} title={s.title} badge="AI-drafted — review">
          <Blocks blocks={s.blocks} />
          <FlagList flags={s.flags} />
          {s.sources.length ? (
            <details className="text-xs text-zinc-600">
              <summary className="cursor-pointer select-none">Sources ({s.sources.length})</summary>
              <ul className="mt-1 space-y-1">
                {s.sources.map((src, i) => (
                  <li key={i}>
                    <span className="text-zinc-800">{src.statement}</span> — {src.sourceLabel}: “{src.quote}”{" "}
                    {src.verified ? <span className="text-emerald-700">✓ found</span> : <span className="font-semibold text-amber-800">not found</span>}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </Section>
      ))}

      <Section title="Timeline · Pricing · Validity · Payment terms · Standard terms" badge="Printed from saved data">
        <p className="text-sm text-zinc-600">
          These parts are filled in by the system from the intake and settings, never by the AI. The full preview comes with the PDF
          workspace (Checkpoint 1.4).
        </p>
      </Section>
    </div>
  );
}

function Section({ title, badge, children }: { title: string; badge: string; children: ReactNode }) {
  return (
    <div className="space-y-2 rounded-lg border border-zinc-200 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-sm font-semibold text-zinc-900">{title}</h4>
        <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-[11px] font-medium text-zinc-600">{badge}</span>
      </div>
      {children}
    </div>
  );
}
