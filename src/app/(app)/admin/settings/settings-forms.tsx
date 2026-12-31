"use client";

import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { fingerprint, useStoredDraft } from "@/lib/client/stored-draft";
import { RestoredNote } from "@/components/restored-note";
import { centsToInput, parseMoney, parsePercent, bpsToInput } from "@/lib/intake/parse";
import { PAYMENT_TERM_OPTIONS } from "@/lib/intake/types";
import type { AiSettingsValue, BusinessProfile, ProposalTerms, RateCard, SettingsSnapshot } from "@/lib/settings/schema";
import { removeLogo, saveSetting, uploadLogo, type SettingsResult } from "./actions";

const input = "w-full rounded-md border border-zinc-300 px-2 py-1.5 text-sm";
const primary = "rounded-md bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-zinc-700 disabled:opacity-50";
const secondary = "rounded-md border border-zinc-300 px-3 py-1.5 text-sm hover:bg-zinc-50 disabled:opacity-50";

function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string; children: ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="text-sm font-medium text-zinc-800">{label}</span>
      {children}
      {hint ? <span className="block text-xs text-zinc-500">{hint}</span> : null}
      {error ? <span className="block text-xs text-red-700">{error}</span> : null}
    </label>
  );
}

function useSave() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<SettingsResult | null>(null);
  async function run(fn: () => Promise<SettingsResult>, onOk?: () => void) {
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
  const err = (path: string) => result?.fieldErrors?.[path];
  return { busy, result, run, err };
}

function Group({ title, description, children, footer }: { title: string; description: string; children: ReactNode; footer: ReactNode }) {
  return (
    <section className="space-y-4 rounded-xl border border-zinc-200 bg-white p-5">
      <div>
        <h2 className="text-base font-semibold text-zinc-900">{title}</h2>
        <p className="text-sm text-zinc-500">{description}</p>
      </div>
      {children}
      <div className="flex flex-wrap items-center gap-3 border-t border-zinc-100 pt-3">{footer}</div>
    </section>
  );
}

function Status({ result }: { result: SettingsResult | null }) {
  if (!result) return null;
  return (
    <p role={result.ok ? "status" : "alert"} className={`text-sm ${result.ok ? "text-emerald-800" : "text-red-700"}`}>
      {result.message}
      {result.reference ? ` (reference ${result.reference})` : ""}
    </p>
  );
}

// ---------------------------------------------------------------- company and branding

function CompanyForm({ profile, logoUrl }: { profile: BusinessProfile; logoUrl: string | null }) {
  const { value: v, set: setV, clear, restored } = useStoredDraft(`settings-profile:${fingerprint(profile)}`, profile);
  const { busy, result, run, err } = useSave();
  const set = (k: keyof BusinessProfile) => (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value });
  const { logo_path: _logo, ...value } = v;
  void _logo;

  return (
    <Group
      title="Company, branding and sign-off"
      description="Printed on the cover and every page. The reference prefix applies to new proposals only."
      footer={
        <>
          <button type="button" className={primary} disabled={busy} onClick={() => run(() => saveSetting({ key: "business_profile", value }), () => clear())}>
            Save company details
          </button>
          {restored ? <RestoredNote onDiscard={() => clear(profile)} /> : null}
          <Status result={result} />
        </>
      }
    >
      <div className="grid gap-4 md:grid-cols-2">
        <Field label="Company name (as printed)" error={err("company_name")}>
          <input className={input} value={v.company_name} onChange={set("company_name")} maxLength={200} />
        </Field>
        <Field label="Legal name (optional)" error={err("legal_name")}>
          <input className={input} value={v.legal_name} onChange={set("legal_name")} maxLength={200} />
        </Field>
        <Field label="Address" error={err("address")}>
          <textarea className={input} rows={2} value={v.address} onChange={set("address")} maxLength={500} />
        </Field>
        <div className="grid gap-4">
          <Field label="Website" error={err("website")}>
            <input className={input} value={v.website} onChange={set("website")} maxLength={200} />
          </Field>
          <Field label="Phone" error={err("phone")}>
            <input className={input} value={v.phone} onChange={set("phone")} maxLength={200} />
          </Field>
        </div>
        <Field label="Brand colour" hint="Used for headings and the cover bar." error={err("brand_colour")}>
          <span className="flex items-center gap-2">
            <input type="color" value={/^#[0-9A-Fa-f]{6}$/.test(v.brand_colour) ? v.brand_colour : "#1F3A5F"} onChange={set("brand_colour")} aria-label="Pick colour" />
            <input className={input} value={v.brand_colour} onChange={set("brand_colour")} maxLength={7} />
          </span>
        </Field>
        <Field label="Reference prefix" hint="e.g. PRO gives PRO-2027-0001." error={err("reference_prefix")}>
          <input className={input} value={v.reference_prefix} onChange={(e) => setV({ ...v, reference_prefix: e.target.value.toUpperCase() })} maxLength={6} />
        </Field>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-zinc-800">Who signs the proposal</legend>
          <label className="flex items-center gap-2 text-sm">
            <input type="radio" checked={v.signatory_mode === "owner"} onChange={() => setV({ ...v, signatory_mode: "owner" })} /> The salesperson who owns it
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="radio" checked={v.signatory_mode === "named"} onChange={() => setV({ ...v, signatory_mode: "named" })} /> A named person
          </label>
          {v.signatory_mode === "named" ? (
            <div className="grid gap-2 sm:grid-cols-2">
              <Field label="Name" error={err("signatory_name")}>
                <input className={input} value={v.signatory_name} onChange={set("signatory_name")} maxLength={200} />
              </Field>
              <Field label="Title" error={err("signatory_title")}>
                <input className={input} value={v.signatory_title} onChange={set("signatory_title")} maxLength={200} />
              </Field>
            </div>
          ) : null}
        </fieldset>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-zinc-800">Client replies go to</legend>
          <label className="flex items-center gap-2 text-sm">
            <input type="radio" checked={v.reply_to_mode === "salesperson"} onChange={() => setV({ ...v, reply_to_mode: "salesperson" })} /> The salesperson’s email
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="radio" checked={v.reply_to_mode === "fixed"} onChange={() => setV({ ...v, reply_to_mode: "fixed" })} /> A fixed address
          </label>
          {v.reply_to_mode === "fixed" ? (
            <Field label="Reply-to email" error={err("reply_to_email")}>
              <input className={input} type="email" value={v.reply_to_email} onChange={set("reply_to_email")} maxLength={320} />
            </Field>
          ) : null}
        </fieldset>
      </div>
      <LogoForm logoUrl={logoUrl} hasLogo={!!profile.logo_path} />
    </Group>
  );
}

function LogoForm({ logoUrl, hasLogo }: { logoUrl: string | null; hasLogo: boolean }) {
  const { busy, result, run } = useSave();
  return (
    <div className="space-y-2 rounded-lg bg-zinc-50 p-3">
      <p className="text-sm font-medium text-zinc-800">Logo</p>
      {logoUrl ? (
        // eslint-disable-next-line @next/next/no-img-element -- short-lived signed URL from private storage
        <img src={logoUrl} alt="Current logo" className="h-12 w-auto rounded border border-zinc-200 bg-white p-1" />
      ) : (
        <p className="text-xs text-zinc-500">No logo yet — the company name is printed instead.</p>
      )}
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget);
          void run(() => uploadLogo(fd));
        }}
      >
        <input type="file" name="logo" accept="image/png,image/jpeg" className="text-sm" />
        <button type="submit" className={secondary} disabled={busy}>
          Upload
        </button>
        {hasLogo ? (
          <button type="button" className={secondary} disabled={busy} onClick={() => run(() => removeLogo())}>
            Remove logo
          </button>
        ) : null}
      </form>
      <p className="text-xs text-zinc-500">PNG or JPEG, up to 512 KB. A wide logo on a transparent background prints best.</p>
      <Status result={result} />
    </div>
  );
}

// ---------------------------------------------------------------- terms

function TermsForm({ terms }: { terms: ProposalTerms }) {
  const { value: v, set: setV, clear, restored } = useStoredDraft(`settings-terms:${fingerprint(terms)}`, terms);
  const { busy, result, run, err } = useSave();
  const setText = (k: "standard_terms" | "exclusions" | "client_responsibilities" | "contract_note") => (e: { target: { value: string } }) =>
    setV({ ...v, [k]: e.target.value });
  const num = (s: string) => (/^\d+$/.test(s) ? Number(s) : Number.NaN);

  return (
    <Group
      title="Terms, payment and validity"
      description="Printed from here, never written by the AI. Enter the owner’s approved wording; it is stored in the database, not in the code."
      footer={
        <>
          <button type="button" className={primary} disabled={busy} onClick={() => run(() => saveSetting({ key: "proposal_terms", value: v }), () => clear())}>
            Save terms
          </button>
          {restored ? <RestoredNote onDiscard={() => clear(terms)} /> : null}
          <Status result={result} />
        </>
      }
    >
      <div className="grid gap-4 md:grid-cols-3">
        <Field label="Prices valid for (days)" hint="Default for new proposals; 1–180." error={err("default_validity_days")}>
          <input className={input} inputMode="numeric" value={Number.isNaN(v.default_validity_days) ? "" : String(v.default_validity_days)} onChange={(e) => setV({ ...v, default_validity_days: num(e.target.value) })} />
        </Field>
        <Field label="Revision rounds included" hint="Per deliverable; 0–10." error={err("revision_rounds")}>
          <input className={input} inputMode="numeric" value={Number.isNaN(v.revision_rounds) ? "" : String(v.revision_rounds)} onChange={(e) => setV({ ...v, revision_rounds: num(e.target.value) })} />
        </Field>
      </div>
      <Field label="Standard terms" hint="Required before proposals can be submitted. Blank lines separate paragraphs." error={err("standard_terms")}>
        <textarea className={input} rows={8} value={v.standard_terms} onChange={setText("standard_terms")} maxLength={20000} />
      </Field>
      <div className="grid gap-4 md:grid-cols-2">
        <Field label="Exclusions (what is not included)" error={err("exclusions")}>
          <textarea className={input} rows={4} value={v.exclusions} onChange={setText("exclusions")} maxLength={5000} />
        </Field>
        <Field label="Client responsibilities" error={err("client_responsibilities")}>
          <textarea className={input} rows={4} value={v.client_responsibilities} onChange={setText("client_responsibilities")} maxLength={5000} />
        </Field>
      </div>
      <Field label="Contract note" error={err("contract_note")}>
        <input className={input} value={v.contract_note} onChange={setText("contract_note")} maxLength={1000} />
      </Field>
      <div className="grid gap-4 md:grid-cols-3">
        {(["exclusive", "inclusive", "not_applicable"] as const).map((k) => (
          <Field key={k} label={`Tax wording: ${k === "exclusive" ? "prices exclude tax" : k === "inclusive" ? "prices include tax" : "no tax"}`} error={err(`tax_wording.${k}`)}>
            <input className={input} value={v.tax_wording[k]} onChange={(e) => setV({ ...v, tax_wording: { ...v.tax_wording, [k]: e.target.value } })} maxLength={500} />
          </Field>
        ))}
      </div>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium text-zinc-800">Payment terms offered (wording as printed)</legend>
        {err("payment_terms") ? <p className="text-xs text-red-700">{err("payment_terms")}</p> : null}
        {PAYMENT_TERM_OPTIONS.map((o) => {
          const t = v.payment_terms[o.key] ?? { enabled: true, label: o.label };
          return (
            <div key={o.key} className="flex flex-wrap items-center gap-2">
              <label className="flex w-64 items-center gap-2 text-sm">
                <input type="checkbox" checked={t.enabled} onChange={(e) => setV({ ...v, payment_terms: { ...v.payment_terms, [o.key]: { ...t, enabled: e.target.checked } } })} />
                {o.label}
              </label>
              <input className={`${input} flex-1`} value={t.label} onChange={(e) => setV({ ...v, payment_terms: { ...v.payment_terms, [o.key]: { ...t, label: e.target.value } } })} maxLength={300} aria-label={`Printed wording for ${o.label}`} />
            </div>
          );
        })}
      </fieldset>
    </Group>
  );
}

// ---------------------------------------------------------------- rate card

function RateCardForm({ rateCard }: { rateCard: RateCard }) {
  const saved = { rows: rateCard.items.map((i) => ({ service: i.service, unit: i.unit, price: centsToInput(i.min_unit_price_cents) })), discount: bpsToInput(rateCard.max_discount_bps) };
  const { value: form, set: setForm, clear, restored } = useStoredDraft(`settings-ratecard:${fingerprint(rateCard)}`, saved);
  const { rows, discount } = form;
  const setRows = (next: typeof rows) => setForm((f) => ({ ...f, rows: next }));
  const setDiscount = (next: string) => setForm((f) => ({ ...f, discount: next }));
  const { busy, result, run } = useSave();
  const [localError, setLocalError] = useState<string | null>(null);

  function submit() {
    setLocalError(null);
    const items: RateCard["items"] = [];
    for (const [i, r] of rows.entries()) {
      const p = parseMoney(r.price);
      if (!p.ok || p.value === null) return setLocalError(`Line ${i + 1}: ${p.ok ? "enter a minimum price" : p.error}`);
      items.push({ service: r.service.trim(), unit: r.unit.trim(), min_unit_price_cents: p.value });
    }
    const d = parsePercent(discount);
    if (!d.ok || d.value === null) return setLocalError(d.ok ? "Enter the largest discount allowed without a warning." : d.error);
    void run(() => saveSetting({ key: "rate_card", value: { items, max_discount_bps: d.value } }), () => clear());
  }

  return (
    <Group
      title="Rate card and discount limit"
      description="Internal only, never printed. Prices below these minimums, or discounts above the limit, show the approver a warning (Checkpoint 1.5)."
      footer={
        <>
          <button type="button" className={primary} disabled={busy} onClick={submit}>
            Save rate card
          </button>
          {restored ? <RestoredNote onDiscard={() => clear(saved)} /> : null}
          {localError ? <p className="text-sm text-red-700">{localError}</p> : null}
          <Status result={result} />
        </>
      }
    >
      <div className="space-y-2">
        {rows.map((r, i) => (
          <div key={i} className="grid grid-cols-[1fr_8rem_9rem_auto] items-center gap-2">
            <input className={input} placeholder="Service" value={r.service} maxLength={200} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, service: e.target.value } : x)))} aria-label={`Service ${i + 1}`} />
            <input className={input} placeholder="Unit (e.g. day)" value={r.unit} maxLength={40} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, unit: e.target.value } : x)))} aria-label={`Unit ${i + 1}`} />
            <input className={input} placeholder="Minimum $" inputMode="decimal" value={r.price} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, price: e.target.value } : x)))} aria-label={`Minimum price ${i + 1}`} />
            <button type="button" className={secondary} onClick={() => setRows(rows.filter((_, j) => j !== i))}>
              Remove
            </button>
          </div>
        ))}
        <button type="button" className={secondary} onClick={() => setRows([...rows, { service: "", unit: "", price: "" }])} disabled={rows.length >= 200}>
          + Add line
        </button>
      </div>
      <Field label="Largest discount without a warning (%)">
        <input className={`${input} max-w-32`} inputMode="decimal" value={discount} onChange={(e) => setDiscount(e.target.value)} />
      </Field>
    </Group>
  );
}

// ---------------------------------------------------------------- approval, time zone, AI

function OperationsForm({ selfApproval, timeZone, ai }: { selfApproval: boolean; timeZone: string; ai: AiSettingsValue }) {
  const [self, setSelf] = useState(selfApproval);
  const [tz, setTz] = useState(timeZone);
  const [a, setA] = useState({ ...ai, cap: centsToInput(Math.round(ai.daily_spend_cap_micro_usd / 10_000)) });
  const approval = useSave();
  const zone = useSave();
  const aiSave = useSave();
  const [aiError, setAiError] = useState<string | null>(null);
  const zones = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [timeZone];
  const intField = (k: "drafts_per_proposal_per_day" | "analyses_per_proposal_per_day" | "sections_per_proposal_per_day", label: string, max: number) => (
    <Field label={label} hint={`0–${max}`} error={aiSave.err(k)}>
      <input className={input} inputMode="numeric" value={Number.isNaN(a[k]) ? "" : String(a[k])} onChange={(e) => setA({ ...a, [k]: /^\d+$/.test(e.target.value) ? Number(e.target.value) : Number.NaN })} />
    </Field>
  );

  function saveAi() {
    setAiError(null);
    const cap = parseMoney(a.cap);
    if (!cap.ok || cap.value === null) return setAiError(cap.ok ? "Enter the daily spending limit." : cap.error);
    const { cap: _c, ...rest } = a;
    void _c;
    void aiSave.run(() => saveSetting({ key: "ai_settings", value: { ...rest, daily_spend_cap_micro_usd: cap.value! * 10_000 } }));
  }

  return (
    <>
      <Group
        title="Approval"
        description="By default a proposal can’t be approved by the person who prepared it."
        footer={
          <>
            <button type="button" className={primary} disabled={approval.busy} onClick={() => approval.run(() => saveSetting({ key: "self_approval", value: { enabled: self } }))}>
              Save approval rule
            </button>
            <Status result={approval.result} />
          </>
        }
      >
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={self} onChange={(e) => setSelf(e.target.checked)} />
          Allow self-approval (each one is labelled and logged)
        </label>
      </Group>

      <Group
        title="Business time zone"
        description="Dates are stored in UTC and shown and printed in this time zone. Daily AI limits reset at its midnight."
        footer={
          <>
            <button type="button" className={primary} disabled={zone.busy} onClick={() => zone.run(() => saveSetting({ key: "business_timezone", value: tz }))}>
              Save time zone
            </button>
            <Status result={zone.result} />
          </>
        }
      >
        <select className={`${input} max-w-sm`} value={tz} onChange={(e) => setTz(e.target.value)} aria-label="Time zone">
          {zones.map((z) => (
            <option key={z} value={z}>
              {z}
            </option>
          ))}
        </select>
      </Group>

      <Group
        title="AI models and limits"
        description="Sonnet 5.5 at low effort was chosen after the model comparison (DECISIONS #25). The daily limit covers all users."
        footer={
          <>
            <button type="button" className={primary} disabled={aiSave.busy} onClick={saveAi}>
              Save AI settings
            </button>
            {aiError ? <p className="text-sm text-red-700">{aiError}</p> : null}
            <Status result={aiSave.result} />
          </>
        }
      >
        <div className="grid gap-4 md:grid-cols-4">
          <Field label="Daily spending limit ($)" hint="Up to $50.00" error={aiSave.err("daily_spend_cap_micro_usd")}>
            <input className={input} inputMode="decimal" value={a.cap} onChange={(e) => setA({ ...a, cap: e.target.value })} />
          </Field>
          {intField("drafts_per_proposal_per_day", "Drafts per proposal per day", 50)}
          {intField("analyses_per_proposal_per_day", "Intake checks per proposal per day", 50)}
          {intField("sections_per_proposal_per_day", "Section rewrites per proposal per day", 200)}
        </div>
        <div className="grid gap-4 md:grid-cols-4">
          {(["analysis_model", "draft_model"] as const).map((k) => (
            <Field key={k} label={k === "analysis_model" ? "Intake check model" : "Draft and rewrite model"}>
              <select className={input} value={a[k]} onChange={(e) => setA({ ...a, [k]: e.target.value as AiSettingsValue[typeof k] })}>
                <option value="claude-sonnet-5-5">Claude Sonnet 5.5</option>
                <option value="claude-haiku-5-5">Claude Haiku 5.5 (cheapest)</option>
                <option value="claude-opus-5-5">Claude Opus 5.5 (about 2× Sonnet)</option>
              </select>
            </Field>
          ))}
          {(["analysis_effort", "draft_effort"] as const).map((k) => (
            <Field key={k} label={k === "analysis_effort" ? "Intake check effort" : "Draft effort"}>
              <select className={input} value={a[k]} onChange={(e) => setA({ ...a, [k]: e.target.value as AiSettingsValue[typeof k] })}>
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
              </select>
            </Field>
          ))}
        </div>
      </Group>
    </>
  );
}

/** Workspace settings (Admin → Settings). */
export function SettingsForms({ snapshot, ai }: { snapshot: SettingsSnapshot; ai: AiSettingsValue }) {
  return (
    <div className="space-y-6">
      <OperationsForm selfApproval={snapshot.selfApproval} timeZone={snapshot.timeZone} ai={ai} />
    </div>
  );
}

/** What every proposal prints (Admin → Content library). */
export function CompanyContentForm({ profile, logoUrl }: { profile: BusinessProfile; logoUrl: string | null }) {
  return <CompanyForm profile={profile} logoUrl={logoUrl} />;
}
export function TermsContentForm({ terms }: { terms: ProposalTerms }) {
  return <TermsForm terms={terms} />;
}
export function RateCardContentForm({ rateCard }: { rateCard: RateCard }) {
  return <RateCardForm rateCard={rateCard} />;
}
