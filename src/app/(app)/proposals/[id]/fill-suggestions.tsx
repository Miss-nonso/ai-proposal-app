"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { useConfirm } from "@/components/confirm-dialog";
import { formatIsoDate } from "@/lib/intake/dates";
import type { Billing } from "@/lib/intake/types";
import { formatMoney } from "@/lib/money";
import { FILL_FIELD_LABELS, type FillField, type FillOption, type FillSuggestion } from "@/lib/fill/types";
import type { FillDecision, FillView } from "@/lib/proposals/load-fill";
import { decideFillSuggestion, fillFromFiles } from "../ai-actions";

/**
 * Suggestions from files on the Details step. Nothing is applied by itself:
 * each one is recorded (and logged) on the server first, then put into the
 * form, where autosave stores it like anything typed.
 */

export type DateTarget = "call_date" | "start_date" | "end_date";

export type FillControls = {
  fill: FillView | null;
  decisionOf: (id: string) => FillDecision | undefined;
  decide: (id: string, decision: FillDecision["decision"], option: number | null, apply?: () => void) => Promise<void>;
  busy: string | null;
  error: { id: string; message: string } | null;
};

export function useFillControls(fill: FillView | null): FillControls {
  const [local, setLocal] = useState<Record<string, FillDecision>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<FillControls["error"]>(null);
  const decisionOf = (id: string) => (fill ? (local[`${fill.id}:${id}`] ?? fill.decisions[id]) : undefined);
  const decide: FillControls["decide"] = async (id, decision, option, apply) => {
    if (!fill || busy) return;
    setBusy(id);
    setError(null);
    try {
      const r = await decideFillSuggestion({ fillId: fill.id, suggestionId: id, decision, option });
      if (!r.ok) {
        setError({ id, message: r.reference ? `${r.message} (ref ${r.reference})` : r.message });
        return;
      }
      // Recorded first; only then does the value go into the form.
      setLocal((m) => ({ ...m, [`${fill.id}:${id}`]: { decision, option } }));
      apply?.();
    } catch {
      setError({ id, message: "Couldn’t reach the server. Nothing was changed; try again." });
    } finally {
      setBusy(null);
    }
  };
  return { fill, decisionOf, decide, busy, error };
}

function SourceLine({ o }: { o: Pick<FillOption, "file_name" | "quote" | "verified"> }) {
  return (
    <p className="mt-1 text-xs text-zinc-600">
      {o.file_name ? <span className="font-medium">{o.file_name}: </span> : null}
      <q className="italic">{o.quote}</q>
      {!o.verified ? (
        <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 font-medium not-italic text-amber-900">Unverified source</span>
      ) : null}
    </p>
  );
}

function Warnings({ items }: { items: string[] }) {
  if (!items.length) return null;
  return (
    <ul className="mt-1 space-y-0.5 text-xs text-amber-900">
      {items.map((w) => (
        <li key={w}>⚠ {w}</li>
      ))}
    </ul>
  );
}

const box = "mt-2 rounded-md border border-sky-200 bg-sky-50/70 px-3 py-2 text-sm text-zinc-800";
const btnPrimary = "rounded-md bg-zinc-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-zinc-700 disabled:opacity-50";
const btnSecondary = "rounded-md border border-zinc-300 bg-white px-2.5 py-1 text-xs text-zinc-800 hover:bg-zinc-50 disabled:opacity-50";

/** Shown under one field: a suggestion to check, or a question when the files say nothing. */
export function FieldSuggestion({
  controls,
  field,
  current,
  onApply,
  unusableReason,
}: {
  controls: FillControls;
  field: FillField | "client_email";
  current: string;
  onApply: (value: string) => void;
  /** Set when the field isn't shown for the current settings: the suggestion stays visible but can only be dismissed. */
  unusableReason?: string;
}) {
  const ask = useConfirm();
  const [picked, setPicked] = useState<number | null>(null);
  const s = controls.fill?.suggestions.find((x) => x.field === field && (x.kind === "text" || x.kind === "email" || x.kind === "missing"));
  if (!s) return null;

  if (s.kind === "missing") {
    if (current.trim() || unusableReason) return null;
    return (
      <p className="mt-2 rounded-md bg-amber-50 px-3 py-1.5 text-xs text-amber-900">
        Not in the files. Ask the client: <q className="italic">{s.question}</q>
      </p>
    );
  }
  if (s.kind !== "text" && s.kind !== "email") return null;
  if (controls.decisionOf(s.id)) return null;

  const typed = current.trim() !== "";
  const choice = s.options.length > 1;
  const busy = controls.busy === s.id;
  const label = field === "client_email" ? "Client email" : FILL_FIELD_LABELS[field];
  const use = async (i: number) => {
    const value = s.options[i].value;
    if (value.trim() === current.trim()) return void controls.decide(s.id, "accepted", i);
    if (typed && !(await ask({ title: `Replace your ${label.toLowerCase()}?`, body: "What you typed will be replaced by the version from the file.", confirmLabel: "Replace" }))) return;
    await controls.decide(s.id, "accepted", i, () => onApply(value));
  };

  return (
    <div className={box} role="group" aria-label={`Suggestion for ${label}`}>
      <p className="text-xs font-medium text-sky-900">
        {unusableReason ? `${label} from file · check` : `From file · check${typed ? " · your text stays until you choose" : ""}`}
      </p>
      {unusableReason ? <p className="mt-1 text-xs text-zinc-600">{unusableReason}</p> : null}
      <Warnings items={s.warnings} />
      {choice ? (
        <fieldset className="mt-1 space-y-2">
          <legend className="sr-only">Choose a version</legend>
          {s.options.map((o, i) => (
            <label key={i} className="flex cursor-pointer gap-2 rounded border border-transparent p-1 hover:border-sky-200">
              <input type="radio" name={`fill-${s.id}`} checked={picked === i} onChange={() => setPicked(i)} className="mt-1" />
              <span className="min-w-0">
                <span className="block whitespace-pre-line break-words">{o.value}</span>
                <SourceLine o={o} />
              </span>
            </label>
          ))}
        </fieldset>
      ) : (
        <>
          <p className="mt-1 max-h-40 overflow-y-auto whitespace-pre-line break-words">{s.options[0].value}</p>
          <SourceLine o={s.options[0]} />
        </>
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        {unusableReason ? null : (
          <button type="button" className={btnPrimary} disabled={busy || (choice && picked === null)} onClick={() => void use(choice ? picked! : 0)}>
            {choice ? (typed ? "Replace with selected" : "Use selected") : typed ? "Replace with this" : "Use this"}
          </button>
        )}
        <button type="button" className={btnSecondary} disabled={busy} onClick={() => void controls.decide(s.id, "dismissed", null)}>
          Dismiss
        </button>
      </div>
      {controls.error?.id === s.id ? <p role="alert" className="mt-1 text-xs text-red-700">{controls.error.message}</p> : null}
    </div>
  );
}

const BILLING_CHOICES: { value: Billing; label: string }[] = [
  { value: "one_off", label: "One-off" },
  { value: "monthly", label: "Monthly" },
];
const DATE_TARGETS: { value: DateTarget; label: string }[] = [
  { value: "call_date", label: "Date of the call" },
  { value: "start_date", label: "Start date" },
  { value: "end_date", label: "End date" },
];

function AmountRow({ s, controls, onAdd }: { s: Extract<FillSuggestion, { kind: "amount" }>; controls: FillControls; onAdd: (cents: number, billing: Billing) => void }) {
  const [billing, setBilling] = useState<Billing | "">(s.billing ?? "");
  const busy = controls.busy === s.id;
  const usd = s.currency === "USD";
  return (
    <li className="rounded-md border border-zinc-200 bg-white px-3 py-2 text-sm">
      <p className="font-medium text-zinc-900">{usd ? formatMoney({ cents: s.cents, currency: "USD" }) : s.raw}</p>
      <SourceLine o={s.source} />
      <Warnings items={s.warnings} />
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {usd ? (
          <>
            <label className="text-xs text-zinc-700">
              Billing{" "}
              <select value={billing} onChange={(e) => setBilling(e.target.value as Billing)} className="ml-1 rounded border border-zinc-300 bg-white px-1.5 py-1 text-xs">
                <option value="">Choose…</option>
                {BILLING_CHOICES.map((b) => (
                  <option key={b.value} value={b.value}>
                    {b.label}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" className={btnPrimary} disabled={busy || !billing} onClick={() => void controls.decide(s.id, "accepted", null, () => onAdd(s.cents, billing as Billing))}>
              Add as pricing line
            </button>
          </>
        ) : null}
        <button type="button" className={btnSecondary} disabled={busy} onClick={() => void controls.decide(s.id, "dismissed", null)}>
          Dismiss
        </button>
      </div>
      {controls.error?.id === s.id ? <p role="alert" className="mt-1 text-xs text-red-700">{controls.error.message}</p> : null}
    </li>
  );
}

function DateRow({ s, controls, onUse }: { s: Extract<FillSuggestion, { kind: "date" }>; controls: FillControls; onUse: (target: DateTarget, iso: string) => void }) {
  const [target, setTarget] = useState<DateTarget | "">("");
  const busy = controls.busy === s.id;
  return (
    <li className="rounded-md border border-zinc-200 bg-white px-3 py-2 text-sm">
      <p className="font-medium text-zinc-900">{formatIsoDate(s.iso)}</p>
      <SourceLine o={s.source} />
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <label className="text-xs text-zinc-700">
          Use as{" "}
          <select value={target} onChange={(e) => setTarget(e.target.value as DateTarget)} className="ml-1 rounded border border-zinc-300 bg-white px-1.5 py-1 text-xs">
            <option value="">Choose…</option>
            {DATE_TARGETS.map((d) => (
              <option key={d.value} value={d.value}>
                {d.label}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className={btnPrimary} disabled={busy || !target} onClick={() => void controls.decide(s.id, "accepted", null, () => onUse(target as DateTarget, s.iso))}>
          Use date
        </button>
        <button type="button" className={btnSecondary} disabled={busy} onClick={() => void controls.decide(s.id, "dismissed", null)}>
          Dismiss
        </button>
      </div>
      {controls.error?.id === s.id ? <p role="alert" className="mt-1 text-xs text-red-700">{controls.error.message}</p> : null}
    </li>
  );
}

/** The "Fill in from your files" bar at the top of Details, with amounts and dates found in the files. */
export function FillBar({
  proposalId,
  controls,
  fillableFiles,
  blockedReason,
  getRevision,
  timeZone,
  onAddAmount,
  onUseDate,
}: {
  proposalId: string;
  controls: FillControls;
  fillableFiles: number;
  /** Why a run can't start now (unsaved edits, save problem), or null. */
  blockedReason: string | null;
  getRevision: () => number;
  timeZone: string;
  onAddAmount: (cents: number, billing: Billing) => void;
  onUseDate: (target: DateTarget, iso: string) => void;
}) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [running, setRunning] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const fill = controls.fill;

  const open = (fill?.suggestions ?? []).filter((s) => s.kind !== "missing" && !controls.decisionOf(s.id));
  const fieldCount = open.filter((s) => s.kind === "text" || s.kind === "email").length;
  const amounts = open.filter((s): s is Extract<FillSuggestion, { kind: "amount" }> => s.kind === "amount");
  const dates = open.filter((s): s is Extract<FillSuggestion, { kind: "date" }> => s.kind === "date");
  const missing = (fill?.suggestions ?? []).filter((s) => s.kind === "missing").length;

  const run = async () => {
    setRunning(true);
    setMessage(null);
    try {
      const r = await fillFromFiles({ proposalId, expectedRevision: getRevision() });
      setMessage({ ok: r.ok, text: !r.ok && r.reference ? `${r.message} (ref ${r.reference})` : r.message });
      if (r.ok) startTransition(() => router.refresh());
    } catch {
      setMessage({ ok: false, text: "Couldn’t reach the server. Nothing was changed; try again." });
    } finally {
      setRunning(false);
    }
  };

  return (
    <section aria-labelledby="fill-title" className="space-y-3 rounded-xl border border-sky-200 bg-sky-50/40 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id="fill-title" className="text-sm font-semibold text-zinc-900">Fill in from your files</h2>
          <p className="mt-0.5 text-xs text-zinc-600">
            {fillableFiles
              ? `Suggests details from ${fillableFiles} client file${fillableFiles === 1 ? "" : "s"}. Internal-only files, internal notes and old proposals are never used. Nothing changes until you choose.`
              : "Add or paste a client file on the Files step first. Internal-only files and old proposals are never used."}
          </p>
        </div>
        <button
          type="button"
          className="rounded-md bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-zinc-700 disabled:opacity-50"
          disabled={running || !fillableFiles || !!blockedReason}
          title={blockedReason ?? undefined}
          onClick={() => void run()}
        >
          {running ? "Reading files…" : fill ? "Read files again" : "Fill in from files"}
        </button>
      </div>
      {blockedReason && fillableFiles ? <p className="text-xs text-zinc-600">{blockedReason}</p> : null}
      {message ? (
        <p role="status" className={`text-sm ${message.ok ? "text-emerald-800" : "text-red-700"}`}>
          {message.text}
        </p>
      ) : null}

      {fill ? (
        <>
          <p className="text-xs text-zinc-700">
            {fieldCount + amounts.length + dates.length === 0 && missing === 0
              ? "Nothing left to check from the last reading."
              : [
                  fieldCount ? `${fieldCount} field suggestion${fieldCount === 1 ? "" : "s"} shown beside the fields below` : "",
                  amounts.length ? `${amounts.length} amount${amounts.length === 1 ? "" : "s"}` : "",
                  dates.length ? `${dates.length} date${dates.length === 1 ? "" : "s"}` : "",
                  missing ? `${missing} detail${missing === 1 ? "" : "s"} not in the files` : "",
                ]
                  .filter(Boolean)
                  .join(" · ")}
            <span className="text-zinc-500">
              {" "}
              (read {new Date(fill.createdAt).toLocaleString("en-GB", { timeZone, dateStyle: "medium", timeStyle: "short" })})
            </span>
          </p>
          {amounts.length ? (
            <div>
              <h3 className="text-xs font-semibold text-zinc-800">Amounts found in the files</h3>
              <p className="text-xs text-zinc-600">Found by the system, not the AI. Choose one-off or monthly; they are never added together.</p>
              <ul className="mt-2 grid gap-2 sm:grid-cols-2">
                {amounts.map((s) => (
                  <AmountRow key={`${fill.id}:${s.id}`} s={s} controls={controls} onAdd={onAddAmount} />
                ))}
              </ul>
            </div>
          ) : null}
          {dates.length ? (
            <div>
              <h3 className="text-xs font-semibold text-zinc-800">Dates found in the files</h3>
              <ul className="mt-2 grid gap-2 sm:grid-cols-2">
                {dates.map((s) => (
                  <DateRow key={`${fill.id}:${s.id}`} s={s} controls={controls} onUse={onUseDate} />
                ))}
              </ul>
            </div>
          ) : null}
          {fill.notes.length ? (
            <details className="text-xs text-zinc-700">
              <summary className="cursor-pointer select-none font-medium">Notes from the reading ({fill.notes.length})</summary>
              <ul className="mt-1 list-disc space-y-0.5 pl-5">
                {fill.notes.map((n, i) => (
                  <li key={i}>{n}</li>
                ))}
              </ul>
            </details>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
