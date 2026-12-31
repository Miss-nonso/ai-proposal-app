"use client";

import { Fragment, useEffect, useState, type ReactNode } from "react";
import { SECTION_KEYS, SECTION_TITLES, type Block, type Flag, type SectionKey, type SourceRef } from "@/lib/ai/schemas";
import { BASIS_LABELS, changedParts, type Basis } from "@/lib/draft/basis";
import { blocksToText, textToBlocks } from "@/lib/draft/markup";
import type { WorkspaceSection } from "@/lib/proposals/load-ai";
import { chooseVersion, confirmSection, regenerateOneSection, saveSection } from "../section-actions";
import { clearStoredDraft, readStoredDraft, useStoredDraft } from "@/lib/client/stored-draft";

export type SectionEnv = {
  proposalId: string;
  draftId: string;
  canEdit: boolean;
  intakeRevision: number;
  /** Why AI actions can't run right now (unsaved intake, limits…), or null. */
  aiBlockedReason: string | null;
  basis: Basis;
  onChanged: () => void;
};

type Result = { ok: boolean; message: string; reference?: string };
const QUICK = ["Shorter", "More detail", "More technical", "Simpler language", "Warmer tone"];

export function Bold({ text }: { text: string }) {
  const parts = text.split("**");
  return <>{parts.map((p, i) => (i % 2 === 1 ? <strong key={i}>{p}</strong> : <Fragment key={i}>{p}</Fragment>))}</>;
}

export function Blocks({ blocks }: { blocks: Block[] }) {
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

export function FlagList({ flags }: { flags: Flag[] }) {
  if (!flags.length) return null;
  return (
    <ul className="space-y-1">
      {flags.map((f, i) => (
        <li key={i} className={`rounded-md px-2 py-1 text-xs ${f.severity === "blocked" ? "bg-red-50 text-red-900" : "bg-amber-50 text-amber-900"}`}>
          <span className="font-semibold">{f.severity === "blocked" ? "Blocked" : "Review"}:</span>{" "}
          {f.kind !== "markup" ? <span className="font-mono">“{f.text}”</span> : null} {f.message}
        </li>
      ))}
    </ul>
  );
}

function Sources({ sources, edited }: { sources: SourceRef[]; edited: boolean }) {
  if (!sources.length) return null;
  return (
    <details className="text-xs text-zinc-600">
      <summary className="cursor-pointer select-none">
        Sources ({sources.length}){edited ? " — from the AI version; check they still apply to your text" : ""}
      </summary>
      <ul className="mt-1 space-y-1">
        {sources.map((src, i) => (
          <li key={i}>
            <span className="text-zinc-800">{src.statement}</span> — {src.sourceLabel}: “{src.quote}”{" "}
            {src.verified ? <span className="text-emerald-700">✓ found</span> : <span className="font-semibold text-amber-800">not found</span>}
          </li>
        ))}
      </ul>
    </details>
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

function Card({ title, badges, children }: { title: string; badges: ReactNode; children: ReactNode }) {
  return (
    <div className="space-y-2 rounded-lg border border-zinc-200 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-sm font-semibold text-zinc-900">{title}</h4>
        <div className="flex flex-wrap items-center gap-1.5">{badges}</div>
      </div>
      {children}
    </div>
  );
}

const btn = "rounded-md border border-zinc-300 px-2 py-1 text-xs hover:bg-zinc-50 disabled:opacity-50";
const primary = "rounded-md bg-zinc-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-zinc-700 disabled:opacity-50";

function useSectionAction(env: SectionEnv) {
  const [busy, setBusy] = useState<{ what: string; since: number } | null>(null);
  const [msg, setMsg] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  async function act(what: string, fn: () => Promise<Result>, after?: (r: Result) => void) {
    setMsg(null);
    setBusy({ what, since: Date.now() });
    try {
      const r = await fn();
      setMsg({
        tone: r.ok ? "ok" : "error",
        text: r.reference ? `${r.message} (reference ${r.reference})` : r.message,
      });
      after?.(r);
    } catch {
      setMsg({
        tone: "error",
        text: "Couldn’t reach the server. Nothing was changed; try again.",
      });
    } finally {
      setBusy(null);
      env.onChanged();
    }
  }
  return { busy, msg, act };
}

/** Editor shared by existing and new sections. */
function Editor({
  initial,
  storageKey,
  disabled,
  onSave,
  onCancel,
}: {
  initial: string;
  /** Where unsaved text is kept in this browser (the caller clears it after saving or cancelling). */
  storageKey: string;
  disabled: boolean;
  onSave: (text: string) => void;
  onCancel: () => void;
}) {
  const { value: text, set: setText, restored } = useStoredDraft(storageKey, initial);
  const parsed = textToBlocks(text);
  return (
    <div className="space-y-2">
      {restored ? <p className="text-xs text-sky-800">Restored the unsaved text you were writing. Save it, or Cancel to discard it.</p> : null}
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={Math.min(24, Math.max(6, text.split("\n").length + 2))}
        className="w-full rounded-md border border-zinc-300 p-2 font-mono text-sm leading-relaxed"
        aria-label="Section text"
        autoFocus
      />
      <p className="text-xs text-zinc-500">
        Blank line = new paragraph · start a line with “- ” for a bullet · **bold**. Prices, dates and terms are printed from saved data — don’t type them here.
      </p>
      {parsed.problems.length ? <p className="text-xs text-red-700">{parsed.problems.join(" ")}</p> : null}
      <div className="flex gap-2">
        <button type="button" className={primary} disabled={disabled || parsed.problems.length > 0} onClick={() => onSave(text)}>
          Save section
        </button>
        <button type="button" className={btn} disabled={disabled} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

function RegeneratePanel({
  disabled,
  reason,
  onRun,
  onCancel,
}: {
  disabled: boolean;
  reason: string | null;
  onRun: (i: string) => void;
  onCancel: () => void;
}) {
  const [instruction, setInstruction] = useState("");
  return (
    <div className="space-y-2 rounded-md bg-zinc-50 p-3">
      <label className="block text-xs font-medium text-zinc-700" htmlFor="regen-instruction">
        What should change? (optional)
      </label>
      <input
        id="regen-instruction"
        value={instruction}
        maxLength={300}
        onChange={(e) => setInstruction(e.target.value)}
        placeholder="e.g. shorter, more technical, mention the pilot first"
        className="w-full rounded-md border border-zinc-300 px-2 py-1 text-sm"
      />
      <div className="flex flex-wrap gap-1.5">
        {QUICK.map((q) => (
          <button key={q} type="button" className={btn} onClick={() => setInstruction(q.toLowerCase())}>
            {q}
          </button>
        ))}
      </div>
      <p className="text-xs text-zinc-500">Only this section changes. The others are sent as read-only context, with amounts and emails removed.</p>
      {reason ? <p className="text-xs text-amber-800">{reason}</p> : null}
      <div className="flex gap-2">
        <button type="button" className={primary} disabled={disabled || !!reason} onClick={() => onRun(instruction)}>
          Regenerate this section
        </button>
        <button type="button" className={btn} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

export function SectionCard({ section, env }: { section: WorkspaceSection; env: SectionEnv }) {
  const [mode, setMode] = useState<"view" | "edit" | "regenerate">("view");
  // Unsaved edits are kept per section revision; a newer saved revision starts clean.
  const draftKey = `section:${env.draftId}:${section.key}:${section.revision}`;
  useEffect(() => {
    if (env.canEdit && readStoredDraft<string>(draftKey) !== null) queueMicrotask(() => setMode("edit"));
  }, [draftKey, env.canEdit]);
  const { busy, msg, act } = useSectionAction(env);
  const stale = changedParts(section, env.basis);
  const ids = {
    proposalId: env.proposalId,
    draftId: env.draftId,
    key: section.key,
    expectedRevision: section.revision,
  };
  // After a successful action the page reloads its data, which can take a few
  // seconds; until the new revision arrives, show what was saved, not the old text.
  const [pending, setPending] = useState<{
    rev: number;
    blocks?: Block[];
  } | null>(null);
  const waiting = pending !== null && pending.rev === section.revision;
  const markPending = (r: Result, blocks?: Block[]) => {
    if (r.ok) setPending({ rev: section.revision, blocks });
  };
  const edited = waiting && pending.blocks ? true : section.origin === "edited";

  const badges = (
    <>
      {stale.length ? <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-semibold text-amber-900">May be out of date</span> : null}
      <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${edited ? "bg-sky-100 text-sky-800" : "bg-zinc-100 text-zinc-600"}`}>
        {edited ? "Edited by hand" : "AI-drafted — review"}
      </span>
    </>
  );

  return (
    <Card title={section.title} badges={badges}>
      {stale.length ? (
        <div className="flex flex-wrap items-center gap-2 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <span>
            The {stale.map((p) => BASIS_LABELS[p]).join(", ")} changed after this section was written. Check it, regenerate it, or confirm it’s still right.
          </span>
          {env.canEdit ? (
            <button
              type="button"
              className={btn}
              disabled={!!busy || !!env.aiBlockedReason?.startsWith("Waiting")}
              onClick={() =>
                act(
                  "confirm",
                  () => confirmSection(ids),
                  (r) => markPending(r),
                )
              }
            >
              Still correct
            </button>
          ) : null}
        </div>
      ) : null}

      {section.candidate && !waiting ? (
        <div className="space-y-2 rounded-md border border-violet-200 bg-violet-50/40 p-3">
          <p className="text-xs text-violet-900">
            You edited this section by hand, so the regenerated text was not applied. Compare and choose
            {section.candidate.instruction ? ` (request: “${section.candidate.instruction}”)` : ""}.
          </p>
          <div className="grid gap-3 md:grid-cols-2">
            <div className="space-y-2 rounded-md border border-zinc-200 bg-white p-3">
              <p className="text-xs font-semibold text-zinc-700">Your current text</p>
              <Blocks blocks={section.blocks} />
              <FlagList flags={section.flags} />
            </div>
            <div className="space-y-2 rounded-md border border-violet-200 bg-white p-3">
              <p className="text-xs font-semibold text-violet-800">New AI version</p>
              <Blocks blocks={section.candidate.blocks} />
              <FlagList flags={section.candidate.flags} />
            </div>
          </div>
          {env.canEdit ? (
            <div className="flex gap-2">
              <button
                type="button"
                className={btn}
                disabled={!!busy}
                onClick={() =>
                  act(
                    "choose",
                    () => chooseVersion({ ...ids, choice: "keep" }),
                    (r) => markPending(r),
                  )
                }
              >
                Keep my text
              </button>
              <button
                type="button"
                className={primary}
                disabled={!!busy}
                onClick={() =>
                  act(
                    "choose",
                    () => chooseVersion({ ...ids, choice: "new" }),
                    (r) => markPending(r),
                  )
                }
              >
                Use the new version
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {mode === "edit" ? (
        <Editor
          initial={blocksToText(section.blocks)}
          storageKey={draftKey}
          disabled={!!busy}
          onCancel={() => {
            clearStoredDraft(draftKey);
            setMode("view");
          }}
          onSave={(text) =>
            act(
              "save",
              () => saveSection({ ...ids, text }),
              (r) => {
                markPending(r, textToBlocks(text).blocks);
                if (r.ok) {
                  clearStoredDraft(draftKey);
                  setMode("view");
                }
              },
            )
          }
        />
      ) : (
        <>
          {waiting && pending.blocks ? <Blocks blocks={pending.blocks} /> : section.candidate ? null : <Blocks blocks={section.blocks} />}
          {section.candidate || waiting ? null : <FlagList flags={section.flags} />}
          <Sources sources={section.sources} edited={edited} />
        </>
      )}

      {mode === "regenerate" ? (
        <RegeneratePanel
          disabled={!!busy}
          reason={env.aiBlockedReason}
          onCancel={() => setMode("view")}
          onRun={(instruction) =>
            act(
              "regenerate",
              () =>
                regenerateOneSection({
                  ...ids,
                  intakeRevision: env.intakeRevision,
                  instruction,
                }),
              (r) => {
                markPending(r);
                if (r.ok) setMode("view");
              },
            )
          }
        />
      ) : null}

      {busy?.what === "regenerate" ? (
        <p className="text-xs text-zinc-600" aria-live="polite">
          Rewriting this section… <Elapsed since={busy.since} />
        </p>
      ) : null}
      {waiting ? (
        <p className="text-xs text-zinc-500" aria-live="polite">
          Loading the saved version…
        </p>
      ) : null}
      {msg ? (
        <p role={msg.tone === "error" ? "alert" : "status"} className={`text-xs ${msg.tone === "error" ? "text-red-700" : "text-emerald-800"}`}>
          {msg.text}
        </p>
      ) : null}

      {env.canEdit && mode === "view" ? (
        <div className="flex flex-wrap gap-2 pt-1">
          <button type="button" className={btn} disabled={!!busy} onClick={() => setMode("edit")}>
            Edit
          </button>
          <button type="button" className={btn} disabled={!!busy} onClick={() => setMode("regenerate")}>
            Regenerate…
          </button>
        </div>
      ) : null}
    </Card>
  );
}

/** Sections not in the draft (left out or missing) can be written by hand or generated. */
export function MissingSections({ present, env }: { present: SectionKey[]; env: SectionEnv }) {
  const missing = SECTION_KEYS.filter((k) => !present.includes(k));
  const [open, setOpen] = useState<{
    key: SectionKey;
    mode: "edit" | "regenerate";
  } | null>(null);
  const { busy, msg, act } = useSectionAction(env);
  const newKey = (k: SectionKey) => `section:${env.draftId}:${k}:new`;
  const missingList = missing.join(",");
  // Reopen a new section someone was writing before a refresh.
  useEffect(() => {
    if (!env.canEdit) return;
    const k = (missingList ? (missingList.split(",") as SectionKey[]) : []).find((m) => readStoredDraft<string>(`section:${env.draftId}:${m}:new`) !== null);
    if (k) queueMicrotask(() => setOpen((o) => o ?? { key: k, mode: "edit" }));
  }, [env.canEdit, env.draftId, missingList]);
  if (!missing.length || !env.canEdit) return null;
  return (
    <div className="space-y-2 rounded-lg border border-dashed border-zinc-300 p-4">
      <p className="text-xs text-zinc-600">Not in this draft: add a section if the proposal needs it.</p>
      <div className="flex flex-wrap gap-2">
        {missing.map((k) => (
          <span key={k} className="inline-flex items-center gap-1 rounded-md bg-zinc-50 px-2 py-1 text-xs">
            {SECTION_TITLES[k]}
            <button type="button" className={btn} disabled={!!busy} onClick={() => setOpen({ key: k, mode: "edit" })}>
              Write
            </button>
            <button type="button" className={btn} disabled={!!busy} onClick={() => setOpen({ key: k, mode: "regenerate" })}>
              Generate
            </button>
          </span>
        ))}
      </div>
      {open?.mode === "edit" ? (
        <Editor
          key={open.key}
          initial=""
          storageKey={newKey(open.key)}
          disabled={!!busy}
          onCancel={() => {
            clearStoredDraft(newKey(open.key));
            setOpen(null);
          }}
          onSave={(text) =>
            act(
              "save",
              () =>
                saveSection({
                  proposalId: env.proposalId,
                  draftId: env.draftId,
                  key: open.key,
                  expectedRevision: 0,
                  text,
                }),
              (r) => {
                if (r.ok) {
                  clearStoredDraft(newKey(open.key));
                  setOpen(null);
                }
              },
            )
          }
        />
      ) : null}
      {open?.mode === "regenerate" ? (
        <RegeneratePanel
          disabled={!!busy}
          reason={env.aiBlockedReason}
          onCancel={() => setOpen(null)}
          onRun={(instruction) =>
            act(
              "regenerate",
              () =>
                regenerateOneSection({
                  proposalId: env.proposalId,
                  draftId: env.draftId,
                  key: open.key,
                  expectedRevision: 0,
                  intakeRevision: env.intakeRevision,
                  instruction,
                }),
              (r) => r.ok && setOpen(null),
            )
          }
        />
      ) : null}
      {busy?.what === "regenerate" ? (
        <p className="text-xs text-zinc-600" aria-live="polite">
          Writing the section… <Elapsed since={busy.since} />
        </p>
      ) : null}
      {msg ? <p className={`text-xs ${msg.tone === "error" ? "text-red-700" : "text-emerald-800"}`}>{msg.text}</p> : null}
    </div>
  );
}
