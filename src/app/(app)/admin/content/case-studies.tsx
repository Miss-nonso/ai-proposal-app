"use client";

import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import type { CaseStudy, CaseStudyInput } from "@/lib/content/case-studies";
import { saveCaseStudy, setCaseStudyArchived, type ContentResult } from "./actions";

const input = "w-full rounded-md border border-zinc-300 px-2 py-1.5 text-sm";
const primary = "rounded-md bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-zinc-700 disabled:opacity-50";
const secondary = "rounded-md border border-zinc-300 px-3 py-1.5 text-sm hover:bg-zinc-50 disabled:opacity-50";

const EMPTY: CaseStudyInput = { title: "", client_label: "", summary: "", body: "", cleared: false };

function Status({ result }: { result: ContentResult | null }) {
  if (!result) return null;
  return (
    <p role={result.ok ? "status" : "alert"} className={`text-sm ${result.ok ? "text-emerald-800" : "text-red-700"}`}>
      {result.message}
      {result.reference ? ` (reference ${result.reference})` : ""}
    </p>
  );
}

function Editor({
  idPrefix,
  initial,
  onSave,
  onCancel,
  busy,
  result,
}: {
  idPrefix: string;
  initial: CaseStudyInput;
  onSave: (v: CaseStudyInput) => void;
  onCancel?: () => void;
  busy: boolean;
  result: ContentResult | null;
}) {
  const [v, setV] = useState<CaseStudyInput>(initial);
  const err = (k: string) => result?.fieldErrors?.[k];
  const set = <K extends keyof CaseStudyInput>(k: K, value: CaseStudyInput[K]) => setV((x) => ({ ...x, [k]: value }));
  const count = (s: string, max: number) => (
    <span className={`text-xs ${s.length > max ? "text-red-700" : "text-zinc-500"}`}>
      {s.length.toLocaleString("en-US")} / {max.toLocaleString("en-US")}
    </span>
  );
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        onSave(v);
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block space-y-1" htmlFor={`${idPrefix}-title`}>
          <span className="text-sm font-medium text-zinc-800">Title</span>
          <input id={`${idPrefix}-title`} className={input} value={v.title} maxLength={150} onChange={(e) => set("title", e.target.value)} />
          {err("title") ? <span className="block text-xs text-red-700">{err("title")}</span> : null}
        </label>
        <label className="block space-y-1" htmlFor={`${idPrefix}-label`}>
          <span className="text-sm font-medium text-zinc-800">Client (as it may be printed)</span>
          <input
            id={`${idPrefix}-label`}
            className={input}
            value={v.client_label}
            maxLength={150}
            placeholder="e.g. A regional dental group"
            onChange={(e) => set("client_label", e.target.value)}
          />
          <span className="block text-xs text-zinc-500">Use the client’s name only if they agreed to be named.</span>
        </label>
      </div>
      <label className="block space-y-1" htmlFor={`${idPrefix}-summary`}>
        <span className="text-sm font-medium text-zinc-800">Short summary {count(v.summary, 600)}</span>
        <textarea id={`${idPrefix}-summary`} className={input} rows={2} value={v.summary} onChange={(e) => set("summary", e.target.value)} />
        <span className="block text-xs text-zinc-500">
          The AI sees only the title and this summary (amounts and emails removed), so it can mention the case study in the proposal text.
        </span>
        {err("summary") ? <span className="block text-xs text-red-700">{err("summary")}</span> : null}
      </label>
      <label className="block space-y-1" htmlFor={`${idPrefix}-body`}>
        <span className="text-sm font-medium text-zinc-800">Text printed in the proposal {count(v.body, 4000)}</span>
        <textarea id={`${idPrefix}-body`} className={input} rows={6} value={v.body} onChange={(e) => set("body", e.target.value)} />
        <span className="block text-xs text-zinc-500">Printed word for word under “Relevant experience”. Never sent to the AI. Leave a blank line between paragraphs.</span>
        {err("body") ? <span className="block text-xs text-red-700">{err("body")}</span> : null}
      </label>
      <label className="flex items-start gap-2 text-sm text-zinc-800" htmlFor={`${idPrefix}-cleared`}>
        <input id={`${idPrefix}-cleared`} type="checkbox" className="mt-0.5 h-4 w-4" checked={v.cleared} onChange={(e) => set("cleared", e.target.checked)} />
        <span>
          Cleared for client use
          <span className="block text-xs text-zinc-500">Only cleared case studies can be chosen for a proposal.</span>
        </span>
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" className={primary} disabled={busy}>
          {busy ? "Saving…" : "Save"}
        </button>
        {onCancel ? (
          <button type="button" className={secondary} onClick={onCancel} disabled={busy}>
            Cancel
          </button>
        ) : null}
        <Status result={result} />
      </div>
    </form>
  );
}

function useRun() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ContentResult | null>(null);
  async function run(fn: () => Promise<ContentResult>, onOk?: () => void) {
    setBusy(true);
    setResult(null);
    try {
      const r = await fn();
      setResult(r);
      if (r.ok) {
        onOk?.();
        router.refresh();
      }
    } catch {
      setResult({ ok: false, message: "Couldn’t reach the server. Nothing was saved; try again." });
    } finally {
      setBusy(false);
    }
  }
  return { busy, result, run, setResult };
}

function Card({ cs, history }: { cs: CaseStudy; history: ReactNode }) {
  const [editing, setEditing] = useState(false);
  const { busy, result, run, setResult } = useRun();
  const retired = !!cs.archived_at;
  return (
    <li className={`space-y-3 rounded-lg border p-4 ${retired ? "border-zinc-200 bg-zinc-50" : "border-zinc-200 bg-white"}`}>
      {editing ? (
        <Editor
          idPrefix={`cs-${cs.id}`}
          initial={{ title: cs.title, client_label: cs.client_label, summary: cs.summary, body: cs.body, cleared: cs.cleared }}
          busy={busy}
          result={result}
          onCancel={() => {
            setEditing(false);
            setResult(null);
          }}
          onSave={(v) => run(() => saveCaseStudy({ id: cs.id, expectedRevision: cs.revision, value: v }), () => setEditing(false))}
        />
      ) : (
        <>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <h3 className="break-words font-medium text-zinc-900">{cs.title}</h3>
              {cs.client_label ? <p className="text-sm text-zinc-500">{cs.client_label}</p> : null}
            </div>
            <span
              className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                retired ? "bg-zinc-200 text-zinc-700" : cs.cleared ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-900"
              }`}
            >
              {retired ? "Retired" : cs.cleared ? "Cleared for client use" : "Not cleared"}
            </span>
          </div>
          <p className="text-sm text-zinc-700">
            <span className="font-medium">Summary:</span> {cs.summary}
          </p>
          <details className="text-sm">
            <summary className="cursor-pointer text-zinc-600">Printed text</summary>
            <p className="mt-1 whitespace-pre-wrap break-words text-zinc-800">{cs.body}</p>
          </details>
          <div className="flex flex-wrap items-center gap-3">
            {!retired ? (
              <button type="button" className={secondary} onClick={() => setEditing(true)} disabled={busy}>
                Edit
              </button>
            ) : null}
            <button
              type="button"
              className={secondary}
              disabled={busy}
              onClick={() => run(() => setCaseStudyArchived({ id: cs.id, archived: !retired }))}
            >
              {retired ? "Restore" : "Retire"}
            </button>
            <Status result={result} />
          </div>
        </>
      )}
      {history}
    </li>
  );
}

export function CaseStudies({ items, histories }: { items: CaseStudy[]; histories: Record<string, ReactNode> }) {
  const [adding, setAdding] = useState(false);
  const [formKey, setFormKey] = useState(0);
  const { busy, result, run, setResult } = useRun();
  const active = items.filter((c) => !c.archived_at);
  const retired = items.filter((c) => c.archived_at);
  return (
    <div className="space-y-4">
      {adding ? (
        <div className="rounded-lg border border-zinc-300 bg-white p-4">
          <h3 className="mb-3 font-medium text-zinc-900">New case study</h3>
          <Editor
            key={formKey}
            idPrefix="cs-new"
            initial={EMPTY}
            busy={busy}
            result={result}
            onCancel={() => {
              setAdding(false);
              setResult(null);
            }}
            onSave={(v) =>
              run(
                () => saveCaseStudy({ id: null, expectedRevision: null, value: v }),
                () => {
                  setAdding(false);
                  setFormKey((k) => k + 1);
                },
              )
            }
          />
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className={primary} onClick={() => setAdding(true)}>
            Add a case study
          </button>
          <Status result={result} />
        </div>
      )}
      {active.length === 0 ? <p className="text-sm text-zinc-500">No case studies yet.</p> : null}
      <ul className="space-y-3">
        {active.map((cs) => (
          <Card key={`${cs.id}-${cs.revision}`} cs={cs} history={histories[cs.id]} />
        ))}
      </ul>
      {retired.length ? (
        <details className="text-sm">
          <summary className="cursor-pointer text-zinc-600">Retired ({retired.length})</summary>
          <ul className="mt-3 space-y-3">
            {retired.map((cs) => (
              <Card key={`${cs.id}-${cs.revision}`} cs={cs} history={histories[cs.id]} />
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}
