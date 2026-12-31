"use client";

import { useConfirm } from "@/components/confirm-dialog";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { CaseStudyChoice } from "@/lib/proposals/load-case-studies";
import { CaseStudyPicker } from "./case-study-picker";
import { INTAKE_BASIS_EVENT, INTAKE_STATE_EVENT, REVEAL_EVENT, publishIntakeIssues } from "@/lib/proposals/intake-events";
import { computeBasis } from "@/lib/draft/basis";
import { formatMoney } from "@/lib/money";
import { formatIsoDate } from "@/lib/intake/dates";
import {
  bpsToInput,
  centiToInput,
  centsToInput,
  parseMoney,
  parsePercent,
  parseQuantity,
} from "@/lib/intake/parse";
import { BILLING_LABELS, computeTotals } from "@/lib/intake/totals";
import {
  PAYMENT_TERM_OPTIONS,
  type Billing,
  type Intake,
  type LineItem,
} from "@/lib/intake/types";
import {
  summarize,
  validateIntake,
  type AttachmentSummary,
  type DuplicateSummary,
  type Issue,
} from "@/lib/intake/validate";
import { archiveProposal, saveIntake, type SaveResult } from "../actions";
import { FILL_FIELDS } from "@/lib/fill/types";
import type { FillView } from "@/lib/proposals/load-fill";
import { FieldSuggestion, FillBar, useFillControls, type DateTarget } from "./fill-suggestions";

// ------------------------------------------------------------------ form state

type Row = {
  key: string;
  kind: "item" | "discount";
  description: string;
  qty: string;
  unit: string;
  price: string;
  max: string;
  billing: Billing;
  is_optional: boolean;
};

type FormState = {
  intake: Intake;
  depositText: string;
  validityText: string;
  durationText: string;
  rows: Row[];
};

let rowCounter = 0;
const newKey = () => `r${Date.now().toString(36)}${(rowCounter++).toString(36)}`;

function toRow(li: LineItem): Row {
  return {
    key: newKey(),
    kind: li.kind,
    description: li.description,
    qty: centiToInput(li.quantity_centi),
    unit: li.unit,
    price: centsToInput(li.unit_price_cents),
    max: centsToInput(li.unit_price_max_cents),
    billing: li.billing,
    is_optional: li.is_optional,
  };
}

function blankRow(kind: Row["kind"] = "item", billing: Billing = "one_off"): Row {
  return { key: newKey(), kind, description: "", qty: "1", unit: "", price: "", max: "", billing, is_optional: false };
}

function toFormState(intake: Intake, items: LineItem[]): FormState {
  return {
    intake,
    depositText: bpsToInput(intake.deposit_bps),
    validityText: intake.validity_days === null ? "" : String(intake.validity_days),
    durationText: intake.duration_value === null ? "" : String(intake.duration_value),
    rows: items.map(toRow),
  };
}

function parseWhole(text: string, min: number, max: number, label: string): { value: number | null; error?: string } {
  const t = text.trim();
  if (t === "") return { value: null };
  if (!/^\d+$/.test(t)) return { value: null, error: `${label} must be a whole number.` };
  const n = Number(t);
  if (n < min || n > max) return { value: null, error: `${label} must be between ${min} and ${max}.` };
  return { value: n };
}

/** Turns what was typed into saveable values plus per-field parse errors. */
function deriveForm(form: FormState) {
  const errors: Record<string, string> = {};
  const intake: Intake = { ...form.intake };

  const dep = parsePercent(form.depositText);
  if (dep.ok) intake.deposit_bps = form.intake.deposit_mode === "percent" ? dep.value : null;
  else errors.deposit_bps = dep.error;

  const validity = parseWhole(form.validityText, 1, 180, "Validity");
  if (validity.error) errors.validity_days = validity.error;
  else intake.validity_days = validity.value;

  const duration = parseWhole(form.durationText, 1, 520, "Duration");
  if (duration.error) errors.duration_value = duration.error;
  else intake.duration_value = duration.value;

  const lineItems: LineItem[] = form.rows.map((r, i) => {
    const q = parseQuantity(r.qty);
    const p = parseMoney(r.price);
    const m = parseMoney(r.max);
    if (!q.ok) errors[`line-${i}-qty`] = q.error;
    if (!p.ok) errors[`line-${i}-price`] = p.error;
    if (!m.ok && intake.pricing_type === "range" && r.kind === "item") errors[`line-${i}-max`] = m.error;
    return {
      kind: r.kind,
      description: r.description,
      quantity_centi: q.ok ? q.value : null,
      unit: r.unit,
      unit_price_cents: p.ok ? p.value : null,
      unit_price_max_cents: intake.pricing_type === "range" && r.kind === "item" && m.ok ? m.value : null,
      billing: r.billing,
      is_optional: r.kind === "discount" ? false : r.is_optional,
    };
  });

  return { intake, lineItems, errors };
}

// ------------------------------------------------------------------ local backup

type Backup = { baseRevision: number; savedAt: number; form: FormState };
const backupKey = (id: string) => `proposal-intake-backup:${id}`;

function readBackup(id: string): Backup | null {
  try {
    const raw = window.localStorage.getItem(backupKey(id));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Backup;
    return parsed && parsed.form && Array.isArray(parsed.form.rows) ? parsed : null;
  } catch {
    return null;
  }
}
function writeBackup(id: string, backup: Backup) {
  try {
    window.localStorage.setItem(backupKey(id), JSON.stringify(backup));
  } catch {
    /* storage full or blocked: the server copy is still the source of truth */
  }
}
function clearBackup(id: string) {
  try {
    window.localStorage.removeItem(backupKey(id));
  } catch {
    /* ignore */
  }
}

/** Compare forms ignoring the random row keys. */
function formFingerprint(form: FormState): string {
  return JSON.stringify(form, (k, v) => (k === "key" ? undefined : v));
}

// ------------------------------------------------------------------ component

type SaveStatus =
  | { kind: "idle" }
  | { kind: "saving" }
  | { kind: "saved"; at: string }
  | { kind: "needs_fix" }
  | { kind: "stale"; currentRevision: number }
  | { kind: "signed_out" }
  | { kind: "forbidden"; message: string }
  | { kind: "invalid"; message: string }
  | { kind: "error"; message: string; reference?: string };

export function IntakeWorkspace(props: {
  proposalId: string;
  initialRevision: number;
  initialIntake: Intake;
  initialLineItems: LineItem[];
  initialDuplicates: DuplicateSummary[];
  attachments: AttachmentSummary[];
  canEdit: boolean;
  salespersonEmail: string;
  internalDomains: string[];
  timeZone: string;
  today: string;
  /** Newest suggestions from files, or null. */
  fill?: FillView | null;
  /** Client files the fill can read (not internal, not old proposals, readable). */
  fillableFiles?: number;
  /** Case studies chosen for this proposal and the ones that can be chosen. */
  caseStudies?: CaseStudyChoice;
  children?: ReactNode;
}) {
  const { proposalId, canEdit, timeZone } = props;

  const [form, setForm] = useState<FormState>(() => toFormState(props.initialIntake, props.initialLineItems));
  const [duplicates, setDuplicates] = useState(props.initialDuplicates);
  const [status, setStatus] = useState<SaveStatus>({ kind: "idle" });
  const [tick, setTick] = useState(0);
  const [restoreOffer, setRestoreOffer] = useState<Backup | null>(null);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const ask = useConfirm();
  const fillControls = useFillControls(props.fill ?? null);
  const [caseStudyIds, setCaseStudyIds] = useState<string[]>(props.caseStudies?.chosenIds ?? []);
  const [revisionTick, setRevisionTick] = useState(0); // re-announce the revision after a case-study change

  const fingerprint = useMemo(() => formFingerprint(form), [form]);
  const derived = useMemo(() => deriveForm(form), [form]);

  const formRef = useRef(form);
  const revisionRef = useRef(props.initialRevision);
  const [initialPrint] = useState(() => formFingerprint(toFormState(props.initialIntake, props.initialLineItems)));
  const savedFingerprintRef = useRef(initialPrint);
  const [savedPrint, setSavedPrint] = useState(initialPrint); // render copy of savedFingerprintRef
  const inFlightRef = useRef(false);
  const savedCompanyRef = useRef(props.initialIntake.company_name.trim().toLowerCase());
  const blockedRef = useRef(false); // stale / signed out / forbidden: stop autosaving

  useEffect(() => {
    formRef.current = form;
  }, [form]);

  // Offer to restore unsaved changes kept in this browser (runs once, after mount).
  useEffect(() => {
    if (!canEdit) return;
    const backup = readBackup(proposalId);
    const serverPrint = initialPrint;
    queueMicrotask(() => {
      if (backup && formFingerprint(backup.form) !== serverPrint) setRestoreOffer(backup);
      else if (backup) clearBackup(proposalId);
    });
  }, [canEdit, proposalId, initialPrint]);

  const save = useCallback(
    async (opts?: { overwriteRevision?: number }) => {
      if (!canEdit || inFlightRef.current) return;
      const snapshot = formRef.current;
      const d = deriveForm(snapshot);
      if (Object.keys(d.errors).length > 0) {
        setStatus({ kind: "needs_fix" });
        return;
      }
      const print = formFingerprint(snapshot);
      const company = d.intake.company_name.trim().toLowerCase();
      inFlightRef.current = true;
      setStatus({ kind: "saving" });
      let result: SaveResult;
      try {
        result = await saveIntake({
          proposalId,
          expectedRevision: opts?.overwriteRevision ?? revisionRef.current,
          intake: d.intake,
          lineItems: d.lineItems,
          checkDuplicates: company !== savedCompanyRef.current,
        });
      } catch {
        result = { status: "error", message: "Couldn’t reach the server. Your changes are kept in this browser; saving will retry.", reference: "" };
      }
      inFlightRef.current = false;

      switch (result.status) {
        case "saved":
          blockedRef.current = false;
          revisionRef.current = result.revision;
          savedFingerprintRef.current = print;
          setSavedPrint(print);
          savedCompanyRef.current = company;
          if (result.duplicates) setDuplicates(result.duplicates);
          setStatus({ kind: "saved", at: result.savedAt });
          if (formFingerprint(formRef.current) === print) clearBackup(proposalId);
          break;
        case "stale":
          blockedRef.current = true;
          setStatus({ kind: "stale", currentRevision: result.currentRevision });
          break;
        case "signed_out":
          blockedRef.current = true;
          setStatus({ kind: "signed_out" });
          break;
        case "forbidden":
          blockedRef.current = true;
          setStatus({ kind: "forbidden", message: result.message });
          break;
        case "invalid":
          setStatus({ kind: "invalid", message: result.message });
          break;
        case "error":
          setStatus({ kind: "error", message: result.message, reference: result.reference || undefined });
          // Retry later; edits made meanwhile are still backed up locally.
          setTimeout(() => setTick((t) => t + 1), 15_000);
          return;
      }
      setTick((t) => t + 1); // re-check: edits may have arrived while saving
    },
    [canEdit, proposalId],
  );

  // Autosave ~1.5 s after the last change; keep a local backup meanwhile.
  useEffect(() => {
    if (!canEdit) return;
    if (fingerprint === savedPrint) return;
    writeBackup(proposalId, { baseRevision: revisionRef.current, savedAt: Date.now(), form });
    if (blockedRef.current || restoreOffer) return;
    const t = setTimeout(() => void save(), 1500);
    return () => clearTimeout(t);
  }, [fingerprint, savedPrint, form, tick, canEdit, proposalId, save, restoreOffer]);

  // Tell the AI panel which saved revision it would use, and whether edits are still unsaved.
  useEffect(() => {
    const dirty = fingerprint !== savedPrint || status.kind === "saving";
    window.dispatchEvent(
      new CustomEvent(INTAKE_STATE_EVENT, {
        detail: { proposalId, revision: revisionRef.current, dirty, problem: ["stale", "signed_out", "forbidden"].includes(status.kind) },
      }),
    );
  }, [fingerprint, savedPrint, status, proposalId, revisionTick]);

  // Warn before leaving with unsaved changes.
  useEffect(() => {
    if (!canEdit) return;
    const handler = (e: BeforeUnloadEvent) => {
      if (formFingerprint(formRef.current) !== savedFingerprintRef.current) e.preventDefault();
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [canEdit]);

  // ---------------------------------------------------------------- updates
  const setIntake = <K extends keyof Intake>(key: K, value: Intake[K]) =>
    setForm((f) => ({ ...f, intake: { ...f.intake, [key]: value } }));
  const setRow = (key: string, patch: Partial<Row>) =>
    setForm((f) => ({ ...f, rows: f.rows.map((r) => (r.key === key ? { ...r, ...patch } : r)) }));
  const addRow = (kind: Row["kind"]) =>
    setForm((f) => ({ ...f, rows: [...f.rows, blankRow(kind, f.rows.at(-1)?.billing ?? "one_off")] }));
  const removeRow = (key: string) => setForm((f) => ({ ...f, rows: f.rows.filter((r) => r.key !== key) }));
  const moveRow = (key: string, dir: -1 | 1) =>
    setForm((f) => {
      const i = f.rows.findIndex((r) => r.key === key);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= f.rows.length) return f;
      const rows = [...f.rows];
      [rows[i], rows[j]] = [rows[j], rows[i]];
      return { ...f, rows };
    });

  // ---------------------------------------------------------------- derived views
  const issues = useMemo(
    () =>
      validateIntake(derived.intake, derived.lineItems, {
        today: props.today,
        salespersonEmail: props.salespersonEmail,
        internalDomains: new Set(props.internalDomains),
        duplicates,
        attachments: props.attachments,
      }),
    [derived, props.today, props.salespersonEmail, props.internalDomains, duplicates, props.attachments],
  );
  const counts = summarize(issues);

  // Tell the step bar how many things need attention.
  useEffect(() => {
    publishIntakeIssues({ proposalId, blocking: counts.blocking, confirm: counts.confirm, warning: counts.warning });
  }, [counts.blocking, counts.confirm, counts.warning, proposalId]);
  const groupCounts = useMemo(() => {
    const out: Record<GroupKey, number> = { client: 0, needs: 0, pricing: 0, timeline: 0 };
    for (const i of issues) {
      if (i.severity === "warning") continue;
      const g = groupOf(i.field);
      if (g) out[g] += 1;
    }
    return out;
  }, [issues]);
  const totals = useMemo(() => computeTotals(derived.lineItems, derived.intake.pricing_type), [derived]);

  // Tell the draft sections which intake parts changed (for "may be out of date").
  const basisKey = useMemo(() => JSON.stringify(computeBasis(derived.intake, derived.lineItems, caseStudyIds)), [derived, caseStudyIds]);
  useEffect(() => {
    window.dispatchEvent(new CustomEvent(INTAKE_BASIS_EVENT, { detail: { proposalId, basis: JSON.parse(basisKey) } }));
  }, [basisKey, proposalId]);
  const isRange = form.intake.pricing_type === "range";
  const errors = derived.errors;
  const fieldIssues = (field: string) => issues.filter((i) => i.field === field && i.severity !== "warning");

  // ---------------------------------------------------------------- suggestions from files
  const suggestionFor = (field: keyof Intake) =>
    canEdit && props.fill && (field === "client_email" || (FILL_FIELDS as readonly string[]).includes(field)) ? (
      <FieldSuggestion
        controls={fillControls}
        field={field as (typeof FILL_FIELDS)[number] | "client_email"}
        current={String(form.intake[field] ?? "")}
        onApply={(value) => setIntake(field, value as never)}
      />
    ) : null;
  const addAmountRow = (cents: number, billing: Billing) => {
    setForm((f) => ({ ...f, rows: [...f.rows, { ...blankRow("item", billing), price: centsToInput(cents) }] }));
    requestAnimationFrame(() => requestAnimationFrame(() => document.getElementById("line-items")?.scrollIntoView({ behavior: "smooth", block: "center" })));
  };
  const applyFileDate = (target: DateTarget, iso: string) =>
    setForm((f) => ({
      ...f,
      intake: {
        ...f.intake,
        [target]: iso,
        timeline_mode: target !== "call_date" && f.intake.timeline_mode === "" ? "dates" : f.intake.timeline_mode,
      },
    }));
  const fillBlocked =
    ["stale", "signed_out", "forbidden"].includes(status.kind)
      ? "Fix the save problem above first."
      : fingerprint !== savedPrint || status.kind === "saving"
        ? "Wait for your changes to save, then read the files."
        : null;

  // ---------------------------------------------------------------- render helpers
  const text = (field: keyof Intake, label: string, opts: { hint?: string; type?: string; placeholder?: string; autoComplete?: string } = {}) => (
    <Field id={`f-${field}`} label={label} hint={opts.hint} issues={fieldIssues(field)}>
      <input
        id={`f-${field}`}
        type={opts.type ?? "text"}
        value={String(form.intake[field] ?? "")}
        placeholder={opts.placeholder}
        autoComplete={opts.autoComplete ?? "off"}
        onChange={(e) => setIntake(field, e.target.value as never)}
        className={inputClass}
      />
      {suggestionFor(field)}
    </Field>
  );
  const area = (field: keyof Intake, label: string, hint?: string, rows = 4) => (
    <Field id={`f-${field}`} label={label} hint={hint} issues={fieldIssues(field)}>
      <textarea
        id={`f-${field}`}
        rows={rows}
        value={String(form.intake[field] ?? "")}
        onChange={(e) => setIntake(field, e.target.value as never)}
        className={inputClass}
      />
      {suggestionFor(field)}
    </Field>
  );

  const jumpTo = (field: string) => {
    const id = field.startsWith("line_items.") ? `line-${field.split(".")[1]}` : field === "line_items" ? "line-items" : field === "attachments" ? "attachments" : `f-${field}`;
    // The target may be on another step (files): ask the step layout to show it first.
    window.dispatchEvent(new CustomEvent(REVEAL_EVENT, { detail: { elementId: id } }));
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const el = document.getElementById(id);
        el?.scrollIntoView({ behavior: "smooth", block: "center" });
        if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || el?.tabIndex === -1) {
          (el as HTMLElement).focus({ preventScroll: true });
        }
      }),
    );
  };

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
      <div className="min-w-0 space-y-6">
        {restoreOffer ? (
          <Banner tone="amber">
            <p>
              This browser has changes to this proposal that were not saved (last edited{" "}
              {new Date(restoreOffer.savedAt).toLocaleString("en-GB", { timeZone, dateStyle: "medium", timeStyle: "short" })}).
              {restoreOffer.baseRevision < props.initialRevision
                ? " The saved version has changed since then (someone saved after you); restoring will replace it with your browser’s copy."
                : ""}
            </p>
            <div className="mt-2 flex gap-2">
              <button
                type="button"
                className={buttonPrimary}
                onClick={() => {
                  setForm({ ...restoreOffer.form, rows: restoreOffer.form.rows.map((r) => ({ ...r, key: newKey() })) });
                  setRestoreOffer(null);
                }}
              >
                Restore my changes
              </button>
              <button
                type="button"
                className={buttonSecondary}
                onClick={() => {
                  clearBackup(proposalId);
                  setRestoreOffer(null);
                }}
              >
                Discard them
              </button>
            </div>
          </Banner>
        ) : null}

        {status.kind === "stale" ? (
          <Banner tone="red">
            <p className="font-medium">This proposal was changed elsewhere (another tab or person). Your latest edits are not saved.</p>
            <p className="mt-1">Choose which version to keep. Your edits are kept in this browser until you decide.</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" className={buttonSecondary} onClick={() => { clearBackup(proposalId); window.location.reload(); }}>
                Load the newer version (lose my edits)
              </button>
              <button type="button" className={buttonPrimary} onClick={() => void save({ overwriteRevision: status.currentRevision })}>
                Keep my version (overwrite)
              </button>
            </div>
          </Banner>
        ) : null}

        {status.kind === "signed_out" ? (
          <Banner tone="red">
            <p className="font-medium">You were signed out. Your edits are kept in this browser.</p>
            <p className="mt-1">
              <a href="/login" target="_blank" rel="noopener" className="underline">Sign in again in a new tab</a>, then come back and press Retry.
            </p>
            <button type="button" className={`${buttonPrimary} mt-2`} onClick={() => { blockedRef.current = false; void save(); }}>
              Retry saving
            </button>
          </Banner>
        ) : null}

        {status.kind === "forbidden" ? (
          <Banner tone="red">
            <p className="font-medium">Your changes can’t be saved: {status.message}</p>
            <p className="mt-1">Reload the page to see the current state. Your edits are kept in this browser.</p>
          </Banner>
        ) : null}

        {canEdit ? (
          <FillBar
            proposalId={proposalId}
            controls={fillControls}
            fillableFiles={props.fillableFiles ?? 0}
            blockedReason={fillBlocked}
            getRevision={() => revisionRef.current}
            timeZone={timeZone}
            onAddAmount={addAmountRow}
            onUseDate={applyFileDate}
          />
        ) : null}

        <nav aria-label="Detail sections" className="flex flex-wrap gap-2">
          {GROUPS.map((g) => (
            <a
              key={g.key}
              href={`#group-${g.key}`}
              onClick={(e) => {
                e.preventDefault();
                document.getElementById(`group-${g.key}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
              }}
              className="inline-flex min-h-9 items-center gap-2 rounded-full border border-zinc-200 bg-white px-3 py-1 text-sm text-zinc-800 hover:border-zinc-400"
            >
              <span aria-hidden className={`h-2 w-2 rounded-full ${groupCounts[g.key] ? "bg-red-500" : "bg-emerald-500"}`} />
              {g.label}
              <span className="text-xs text-zinc-500">{groupCounts[g.key] ? `${groupCounts[g.key]} to fix` : "OK"}</span>
            </a>
          ))}
        </nav>

        <fieldset disabled={!canEdit} className="space-y-6 disabled:opacity-90">
          <Section id="group-client" title="Client" description="Who the proposal is for. The client’s email address is never sent to the AI.">
            <div className="grid gap-4 sm:grid-cols-2">
              {text("company_name", "Company name", { autoComplete: "organization" })}
              {text("contact_name", "Contact name")}
              {text("greeting_name", "Greeting name", { hint: "How the email greets them, e.g. “Ada”. Leave blank to use the first name." })}
              <div>
                {text("client_email", "Client email", { type: "email", hint: "Checked again at sending." })}
                {issues
                  .filter((i) => i.id === "email.confirm")
                  .map((i) => (
                    <div key={i.id} className="mt-2 flex flex-wrap gap-2">
                      {i.suggestion ? (
                        <button type="button" className={buttonSecondary} onClick={() => setIntake("client_email", i.suggestion!)}>
                          Use {i.suggestion}
                        </button>
                      ) : null}
                      <button type="button" className={buttonSecondary} onClick={() => setIntake("client_email_confirmed", i.confirmValue ?? "")}>
                        Yes, {i.confirmValue} is correct
                      </button>
                    </div>
                  ))}
              </div>
              {text("call_date", "Date of the call", { type: "date" })}
            </div>
          </Section>

          <Section id="group-needs" title="What they need" description="Write in your own words. Pasted text is treated as information only; instructions inside it are ignored.">
            {area("client_needs", "Summary of the client’s needs")}
            {area("project_scope", "Project scope", "What is included. Be specific; anything not written here won’t be promised.", 6)}
            {area("goals", "Goals and objectives", undefined, 3)}
            <div className="grid gap-4 sm:grid-cols-2">
              {area("recommended_services", "Recommended services (what we do)", undefined, 4)}
              {area("deliverables", "Deliverables (what they receive)", undefined, 4)}
            </div>
            <Field id="f-internal_notes" label="Internal notes" hint="Private. Never printed in the proposal and never sent to the AI." issues={[]}>
              <textarea
                id="f-internal_notes"
                rows={3}
                value={form.intake.internal_notes}
                onChange={(e) => setIntake("internal_notes", e.target.value)}
                className={`${inputClass} bg-amber-50/50`}
              />
            </Field>
          </Section>

          {props.caseStudies ? (
            <Section
              id="group-case-studies"
              title="Case studies (optional)"
              description="Examples of our past work, approved by an admin. Chosen ones are printed word for word under “Relevant experience”; the AI sees only their title and summary and may mention them."
            >
              <CaseStudyPicker
                proposalId={proposalId}
                canEdit={canEdit}
                options={props.caseStudies.options}
                chosenIds={caseStudyIds}
                waiting={fingerprint !== savedPrint || ["saving", "stale", "signed_out", "forbidden"].includes(status.kind)}
                getRevision={() => revisionRef.current}
                onSaved={(revision, ids) => {
                  revisionRef.current = revision;
                  setCaseStudyIds(ids);
                  setRevisionTick((t) => t + 1);
                }}
              />
            </Section>
          ) : null}

          <Section id="group-pricing" title="Pricing" description="All amounts are in US dollars. Prices are printed exactly as entered here; the AI never writes or changes them.">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field id="f-pricing_type" label="How the price is stated" issues={fieldIssues("pricing_type")}>
                <select id="f-pricing_type" value={form.intake.pricing_type} onChange={(e) => setIntake("pricing_type", e.target.value as Intake["pricing_type"])} className={inputClass}>
                  <option value="">Choose…</option>
                  <option value="fixed">Fixed quote</option>
                  <option value="estimate">Estimate</option>
                  <option value="range">Price range (low – high)</option>
                </select>
              </Field>
              <Field id="f-tax_treatment" label="Tax" issues={fieldIssues("tax_treatment")}>
                <select id="f-tax_treatment" value={form.intake.tax_treatment} onChange={(e) => setIntake("tax_treatment", e.target.value as Intake["tax_treatment"])} className={inputClass}>
                  <option value="">Choose…</option>
                  <option value="exclusive">Prices exclude tax</option>
                  <option value="inclusive">Prices include tax</option>
                  <option value="not_applicable">Tax doesn’t apply</option>
                </select>
              </Field>
            </div>

            <div id="line-items" tabIndex={-1} className="space-y-3">
              {form.rows.length === 0 ? <p className="text-sm text-zinc-500">No lines yet.</p> : null}
              {form.rows.map((r, i) => {
                const lineIssues = issues.filter((x) => x.field === `line_items.${i}` && x.severity !== "warning");
                return (
                  <div key={r.key} id={`line-${i}`} tabIndex={-1} className={`rounded-lg border p-3 ${r.kind === "discount" ? "border-emerald-200 bg-emerald-50/40" : "border-zinc-200 bg-white"}`}>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-500">
                      <span className="font-medium uppercase tracking-wide">{r.kind === "discount" ? `Discount ${i + 1}` : `Line ${i + 1}`}</span>
                      <span className="flex gap-1">
                        <button type="button" className={iconButton} onClick={() => moveRow(r.key, -1)} aria-label="Move up" disabled={i === 0}>↑</button>
                        <button type="button" className={iconButton} onClick={() => moveRow(r.key, 1)} aria-label="Move down" disabled={i === form.rows.length - 1}>↓</button>
                        <button type="button" className={iconButton} onClick={() => removeRow(r.key)} aria-label="Remove line">Remove</button>
                      </span>
                    </div>
                    <div className="mt-2 grid gap-3 sm:grid-cols-12">
                      <label className="sm:col-span-12">
                        <span className={labelClass}>Description</span>
                        <input value={r.description} onChange={(e) => setRow(r.key, { description: e.target.value })} className={inputClass} placeholder={r.kind === "discount" ? "e.g. Returning-client discount" : "e.g. Website design"} />
                      </label>
                      {r.kind === "item" ? (
                        <>
                          <label className="sm:col-span-2">
                            <span className={labelClass}>Quantity</span>
                            <input inputMode="decimal" value={r.qty} onChange={(e) => setRow(r.key, { qty: e.target.value })} className={inputClass} aria-invalid={!!errors[`line-${i}-qty`]} />
                          </label>
                          <label className="sm:col-span-2">
                            <span className={labelClass}>Unit</span>
                            <input value={r.unit} onChange={(e) => setRow(r.key, { unit: e.target.value })} className={inputClass} placeholder="e.g. pages" />
                          </label>
                        </>
                      ) : null}
                      <label className={r.kind === "item" ? (isRange ? "sm:col-span-2" : "sm:col-span-3") : "sm:col-span-4"}>
                        <span className={labelClass}>{r.kind === "discount" ? "Discount amount ($)" : isRange ? "Low price ($)" : "Unit price ($)"}</span>
                        <input inputMode="decimal" value={r.price} onChange={(e) => setRow(r.key, { price: e.target.value })} className={inputClass} aria-invalid={!!errors[`line-${i}-price`]} />
                      </label>
                      {r.kind === "item" && isRange ? (
                        <label className="sm:col-span-2">
                          <span className={labelClass}>High price ($)</span>
                          <input inputMode="decimal" value={r.max} onChange={(e) => setRow(r.key, { max: e.target.value })} className={inputClass} aria-invalid={!!errors[`line-${i}-max`]} />
                        </label>
                      ) : null}
                      <label className={r.kind === "item" ? (isRange ? "sm:col-span-2" : "sm:col-span-3") : "sm:col-span-4"}>
                        <span className={labelClass}>Billing</span>
                        <select value={r.billing} onChange={(e) => setRow(r.key, { billing: e.target.value as Billing })} className={inputClass}>
                          <option value="one_off">One-off</option>
                          <option value="monthly">Monthly</option>
                          <option value="milestone">Per milestone</option>
                        </select>
                      </label>
                      {r.kind === "item" ? (
                        <label className="flex items-end gap-2 pb-2 text-sm text-zinc-700 sm:col-span-2">
                          <input type="checkbox" checked={r.is_optional} onChange={(e) => setRow(r.key, { is_optional: e.target.checked })} className="h-4 w-4 rounded border-zinc-300" />
                          Optional
                        </label>
                      ) : null}
                    </div>
                    <ErrorList messages={[errors[`line-${i}-qty`], errors[`line-${i}-price`], errors[`line-${i}-max`], ...lineIssues.map((x) => x.message)]} />
                  </div>
                );
              })}
              <div className="flex flex-wrap gap-2">
                <button type="button" className={buttonSecondary} onClick={() => addRow("item")} disabled={form.rows.length >= 200}>+ Add line</button>
                <button type="button" className={buttonSecondary} onClick={() => addRow("discount")} disabled={form.rows.length >= 200}>+ Add discount</button>
              </div>
              <ErrorList messages={fieldIssues("line_items").map((x) => x.message)} />
            </div>

            <div className="grid gap-4 sm:grid-cols-3">
              <Field id="f-deposit_mode" label="Deposit" issues={fieldIssues("deposit_mode")}>
                <select id="f-deposit_mode" value={form.intake.deposit_mode} onChange={(e) => setIntake("deposit_mode", e.target.value as Intake["deposit_mode"])} className={inputClass}>
                  <option value="">Choose…</option>
                  <option value="none">No deposit</option>
                  <option value="percent">Deposit (% of one-off total)</option>
                </select>
              </Field>
              {form.intake.deposit_mode === "percent" ? (
                <Field id="f-deposit_bps" label="Deposit %" issues={fieldIssues("deposit_bps")} error={errors.deposit_bps}>
                  <input id="f-deposit_bps" inputMode="decimal" value={form.depositText} onChange={(e) => setForm((f) => ({ ...f, depositText: e.target.value }))} className={inputClass} placeholder="e.g. 50" />
                </Field>
              ) : null}
              <Field id="f-payment_terms" label="Payment terms" issues={fieldIssues("payment_terms")}>
                <select id="f-payment_terms" value={form.intake.payment_terms} onChange={(e) => setIntake("payment_terms", e.target.value)} className={inputClass}>
                  <option value="">Choose…</option>
                  {PAYMENT_TERM_OPTIONS.map((o) => (
                    <option key={o.key} value={o.key}>{o.label}</option>
                  ))}
                </select>
              </Field>
              <Field id="f-validity_days" label="Prices valid for (days)" issues={fieldIssues("validity_days")} error={errors.validity_days}>
                <input id="f-validity_days" inputMode="numeric" value={form.validityText} onChange={(e) => setForm((f) => ({ ...f, validityText: e.target.value }))} className={inputClass} />
              </Field>
            </div>
          </Section>

          <Section id="group-timeline" title="Timeline" description="Dates are printed exactly as entered. Use a start condition if the start date isn’t known yet.">
            <Field id="f-timeline_mode" label="How the timeline is stated" issues={fieldIssues("timeline_mode")}>
              <select id="f-timeline_mode" value={form.intake.timeline_mode} onChange={(e) => setIntake("timeline_mode", e.target.value as Intake["timeline_mode"])} className={`${inputClass} sm:max-w-sm`}>
                <option value="">Choose…</option>
                <option value="duration">Duration (e.g. 6 weeks from start)</option>
                <option value="dates">Fixed start and end dates</option>
                <option value="conditional">Starts when a condition is met</option>
              </select>
            </Field>
            {form.intake.timeline_mode === "duration" ? (
              <div className="grid gap-4 sm:grid-cols-3">
                <Field id="f-duration_value" label="Duration" issues={fieldIssues("duration_value")} error={errors.duration_value}>
                  <input id="f-duration_value" inputMode="numeric" value={form.durationText} onChange={(e) => setForm((f) => ({ ...f, durationText: e.target.value }))} className={inputClass} />
                </Field>
                <Field id="f-duration_unit" label="Unit" issues={fieldIssues("duration_unit")}>
                  <select id="f-duration_unit" value={form.intake.duration_unit} onChange={(e) => setIntake("duration_unit", e.target.value as Intake["duration_unit"])} className={inputClass}>
                    <option value="">Choose…</option>
                    <option value="weeks">weeks</option>
                    <option value="months">months</option>
                  </select>
                </Field>
              </div>
            ) : null}
            {form.intake.timeline_mode === "dates" ? (
              <div className="grid gap-4 sm:grid-cols-3">
                {text("start_date", "Start date", { type: "date" })}
                {text("end_date", "End date", { type: "date" })}
              </div>
            ) : null}
            {form.intake.timeline_mode === "conditional" || form.intake.timeline_mode === "duration" ? (
              text("start_condition", form.intake.timeline_mode === "conditional" ? "Start condition" : "Start condition (optional)", {
                placeholder: "e.g. Work starts within 5 business days of the signed proposal and deposit",
              })
            ) : canEdit && props.fill ? (
              // The field is hidden for this timeline type; keep its suggestion visible so it isn't lost.
              <FieldSuggestion
                controls={fillControls}
                field="start_condition"
                current={form.intake.start_condition}
                onApply={(value) => setIntake("start_condition", value)}
                unusableReason="A start condition is used only when the timeline is a duration or starts on a condition. Change the timeline type above to use it, or dismiss it."
              />
            ) : null}
            {area("timeline_notes", "Timeline notes (optional)", "Phases or dependencies, in plain words.", 2)}
          </Section>

          {props.children}
        </fieldset>

        {canEdit ? (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-zinc-200 pt-4">
            <p className="text-xs text-zinc-500">Archiving hides this proposal from the active list. It can’t be edited afterwards.</p>
            <button
              type="button"
              className="rounded-md border border-red-200 px-3 py-1.5 text-sm text-red-700 hover:bg-red-50"
              onClick={async () => {
                if (!(await ask({ title: "Archive this proposal?", body: "It will no longer be editable and leaves the active list.", confirmLabel: "Archive", danger: true }))) return;
                clearBackup(proposalId);
                const res = await archiveProposal(proposalId);
                if (res && !res.ok) setArchiveError(`${res.message ?? "Couldn’t archive."}${res.reference ? ` (${res.reference})` : ""}`);
              }}
            >
              Archive proposal
            </button>
          </div>
        ) : null}
        {archiveError ? <p className="text-sm text-red-700">{archiveError}</p> : null}
      </div>

      {/* ------------------------------------------------------------ side panel */}
      <aside className="space-y-4 lg:sticky lg:top-20 lg:self-start">
        {canEdit ? <SaveIndicator status={status} timeZone={timeZone} dirty={fingerprint !== savedPrint} onRetry={() => void save()} /> : null}

        <div className="rounded-xl border border-zinc-200 bg-white p-4">
          <h2 className="text-sm font-semibold text-zinc-900">Totals</h2>
          {totals.length === 0 ? (
            <p className="mt-2 text-sm text-zinc-500">Add priced lines to see totals.</p>
          ) : (
            <dl className="mt-2 space-y-3 text-sm">
              {totals.map((t) => (
                <div key={t.billing} className="border-t border-zinc-100 pt-2 first:border-0 first:pt-0">
                  <dt className="font-medium text-zinc-700">{BILLING_LABELS[t.billing]}</dt>
                  {t.discountCents > 0 ? (
                    <dd className="flex justify-between text-zinc-500">
                      <span>Discount</span>
                      <span>−{formatMoney({ cents: t.discountCents, currency: "USD" })}</span>
                    </dd>
                  ) : null}
                  <dd className="flex justify-between font-semibold text-zinc-900">
                    <span>Total{t.billing === "monthly" ? " per month" : ""}</span>
                    <span>
                      {formatMoney({ cents: t.totalCents, currency: "USD" })}
                      {t.totalMaxCents !== null ? ` – ${formatMoney({ cents: t.totalMaxCents, currency: "USD" })}` : ""}
                    </span>
                  </dd>
                  {t.optionalCents > 0 ? (
                    <dd className="flex justify-between text-zinc-500">
                      <span>Optional extras (not included)</span>
                      <span>{formatMoney({ cents: t.optionalCents, currency: "USD" })}</span>
                    </dd>
                  ) : null}
                </div>
              ))}
              {totals.length > 1 ? <p className="text-xs text-zinc-500">Different billing types are shown separately and never added together.</p> : null}
            </dl>
          )}
        </div>

        <div className="rounded-xl border border-zinc-200 bg-white p-4">
          <h2 className="text-sm font-semibold text-zinc-900">Before submitting</h2>
          <p className="mt-1 text-xs text-zinc-500">
            {counts.blocking === 0 && counts.confirm === 0
              ? "Nothing blocks submission."
              : `${counts.blocking} to fix${counts.confirm ? `, ${counts.confirm} to confirm` : ""}${counts.warning ? `, ${counts.warning} to review` : ""}. Drafts save even when incomplete.`}
          </p>
          <ul className="mt-3 max-h-[50vh] space-y-2 overflow-y-auto">
            {issues.map((i) => (
              <IssueItem key={`${i.id}-${i.field}`} issue={i} onJump={() => jumpTo(i.field)} />
            ))}
          </ul>
          {form.intake.call_date ? (
            <p className="mt-3 text-xs text-zinc-400">Call date: {formatIsoDate(form.intake.call_date)}</p>
          ) : null}
        </div>
      </aside>
    </div>
  );
}

// ------------------------------------------------------------------ small parts

const inputClass =
  "mt-1 block w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 shadow-sm focus:border-zinc-500 focus:outline-none focus:ring-2 focus:ring-zinc-200 aria-[invalid=true]:border-red-400 disabled:bg-zinc-50 disabled:text-zinc-600";
const labelClass = "block text-xs font-medium text-zinc-600";
const buttonPrimary = "rounded-md bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-zinc-700 disabled:opacity-50";
const buttonSecondary = "rounded-md border border-zinc-300 bg-white px-3 py-1.5 text-sm text-zinc-800 hover:bg-zinc-50 disabled:opacity-50";
const iconButton = "rounded px-1.5 py-0.5 hover:bg-zinc-100 disabled:opacity-30";

type GroupKey = "client" | "needs" | "pricing" | "timeline";
const GROUPS: { key: GroupKey; label: string }[] = [
  { key: "client", label: "Client" },
  { key: "needs", label: "What they need" },
  { key: "pricing", label: "Pricing" },
  { key: "timeline", label: "Timeline" },
];
const GROUP_FIELDS: Record<GroupKey, string[]> = {
  client: ["company_name", "contact_name", "greeting_name", "client_email", "client_email_confirmed", "call_date"],
  needs: ["client_needs", "project_scope", "goals", "recommended_services", "deliverables"],
  pricing: ["pricing_type", "tax_treatment", "line_items", "deposit_mode", "deposit_bps", "payment_terms", "validity_days", "discount"],
  timeline: ["timeline_mode", "duration_value", "duration_unit", "start_date", "end_date", "start_condition", "timeline_notes"],
};
function groupOf(field: string): GroupKey | null {
  const base = field.split(".")[0];
  for (const g of GROUPS) if (GROUP_FIELDS[g.key].includes(base)) return g.key;
  return null;
}

function Section({ id, title, description, children }: { id?: string; title: string; description?: string; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-20 space-y-4 rounded-xl border border-zinc-200 bg-white p-5">
      <div>
        <h2 className="text-base font-semibold text-zinc-900">{title}</h2>
        {description ? <p className="mt-0.5 text-sm text-zinc-500">{description}</p> : null}
      </div>
      {children}
    </section>
  );
}

function Field({ id, label, hint, issues, error, children }: { id: string; label: string; hint?: string; issues: Issue[]; error?: string; children: ReactNode }) {
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium text-zinc-800">{label}</label>
      {children}
      {hint ? <p className="mt-1 text-xs text-zinc-500">{hint}</p> : null}
      <ErrorList messages={[error, ...issues.filter((i) => i.id !== "email.confirm").map((i) => i.message)]} />
    </div>
  );
}

function ErrorList({ messages }: { messages: (string | undefined)[] }) {
  const list = messages.filter((m): m is string => !!m);
  if (list.length === 0) return null;
  return (
    <ul className="mt-1 space-y-0.5">
      {list.map((m) => (
        <li key={m} className="text-xs text-red-700">{m}</li>
      ))}
    </ul>
  );
}

function Banner({ tone, children }: { tone: "amber" | "red"; children: ReactNode }) {
  const cls = tone === "red" ? "border-red-200 bg-red-50 text-red-900" : "border-amber-200 bg-amber-50 text-amber-900";
  return <div role="alert" className={`rounded-lg border px-4 py-3 text-sm ${cls}`}>{children}</div>;
}

const SEVERITY_STYLE: Record<Issue["severity"], { label: string; cls: string }> = {
  blocking: { label: "Fix", cls: "bg-red-100 text-red-800" },
  confirm: { label: "Confirm", cls: "bg-amber-100 text-amber-800" },
  warning: { label: "Check", cls: "bg-zinc-100 text-zinc-700" },
};

function IssueItem({ issue, onJump }: { issue: Issue; onJump: () => void }) {
  const s = SEVERITY_STYLE[issue.severity];
  return (
    <li>
      <button type="button" onClick={onJump} className="flex w-full items-start gap-2 rounded-md p-1 text-left text-sm hover:bg-zinc-50">
        <span className={`mt-0.5 shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${s.cls}`}>{s.label}</span>
        <span className="text-zinc-700">{issue.message}</span>
      </button>
    </li>
  );
}

function SaveIndicator({ status, timeZone, dirty, onRetry }: { status: SaveStatus; timeZone: string; dirty: boolean; onRetry: () => void }) {
  let content: ReactNode;
  let tone = "text-zinc-600";
  switch (status.kind) {
    case "saving":
      content = "Saving…";
      break;
    case "saved":
      content = dirty
        ? "Unsaved changes…"
        : `Saved at ${new Date(status.at).toLocaleTimeString("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", second: "2-digit" })}`;
      tone = dirty ? "text-zinc-600" : "text-emerald-700";
      break;
    case "needs_fix":
      content = "Not saved: fix the highlighted number fields. Your edits are kept in this browser.";
      tone = "text-amber-800";
      break;
    case "invalid":
      content = `Not saved: ${status.message}`;
      tone = "text-amber-800";
      break;
    case "error":
      content = (
        <>
          {status.message}
          {status.reference ? ` (reference ${status.reference})` : ""}{" "}
          <button type="button" className="underline" onClick={onRetry}>Retry now</button>
        </>
      );
      tone = "text-red-700";
      break;
    case "stale":
      content = "Not saved: newer version exists.";
      tone = "text-red-700";
      break;
    case "signed_out":
      content = "Not saved: signed out.";
      tone = "text-red-700";
      break;
    case "forbidden":
      content = "Not saved: no permission.";
      tone = "text-red-700";
      break;
    default:
      content = dirty ? "Unsaved changes…" : "All changes saved.";
  }
  return (
    <div className={`rounded-xl border border-zinc-200 bg-white px-4 py-3 text-sm ${tone}`} aria-live="polite">
      {content}
    </div>
  );
}
