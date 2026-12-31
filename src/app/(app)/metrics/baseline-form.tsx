"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { Baseline } from "@/lib/metrics/baseline";
import { saveSetting, type SettingsResult } from "../admin/settings/actions";

const input = "w-full rounded-md border border-zinc-300 px-2 py-1.5 text-sm";

const FIELDS: { key: Exclude<keyof Baseline, "note">; label: string; hint: string }[] = [
  { key: "hours_per_proposal", label: "Hours to write one proposal", hint: "e.g. 6 or 4.5" },
  { key: "correction_rounds", label: "Rounds of correction before sending", hint: "e.g. 2" },
  { key: "days_call_to_send", label: "Days from the call to sending", hint: "e.g. 7" },
  { key: "proposals_per_month", label: "Proposals sent per month", hint: "e.g. 10" },
  { key: "win_rate_pct", label: "Win rate (%)", hint: "0 to 100" },
];

/** Admin only: the numbers from before the app, shown beside each measure. Saved as a logged setting. */
export function BaselineForm({ value }: { value: Baseline }) {
  const router = useRouter();
  const [v, setV] = useState<Record<string, string>>(() => ({
    ...Object.fromEntries(FIELDS.map((f) => [f.key, value[f.key] === null ? "" : String(value[f.key])])),
    note: value.note,
  }));
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<SettingsResult | null>(null);

  async function save() {
    const out: Record<string, number | string | null> = { note: v.note };
    const bad: Record<string, string> = {};
    for (const f of FIELDS) {
      const raw = v[f.key].trim().replace(",", ".");
      if (!raw) out[f.key] = null;
      else if (/^\d+(\.\d+)?$/.test(raw)) out[f.key] = Number(raw);
      else bad[f.key] = "Enter a number, or leave it empty";
    }
    if (Object.keys(bad).length) {
      setResult({ ok: false, message: "Some fields need fixing.", fieldErrors: bad });
      return;
    }
    setBusy(true);
    setResult(null);
    try {
      const r = await saveSetting({ key: "baseline", value: out });
      setResult(r);
      if (r.ok) router.refresh();
    } catch {
      setResult({ ok: false, message: "Couldn’t reach the server. Nothing was saved; try again." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="rounded-xl border border-zinc-200 bg-white p-4">
      <summary className="cursor-pointer text-sm font-medium text-zinc-900">Edit the baseline (admin)</summary>
      <p className="mt-2 text-sm text-zinc-600">
        How things were before the app. Leave a field empty if it wasn’t measured. Each change is kept in the activity log.
      </p>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        {FIELDS.map((f) => (
          <label key={f.key} className="block space-y-1">
            <span className="text-sm font-medium text-zinc-800">{f.label}</span>
            <input className={input} inputMode="decimal" value={v[f.key]} placeholder={f.hint} onChange={(e) => setV({ ...v, [f.key]: e.target.value })} />
            {result?.fieldErrors?.[f.key] ? <span className="block text-xs text-red-700">{result.fieldErrors[f.key]}</span> : null}
          </label>
        ))}
        <label className="block space-y-1 sm:col-span-2">
          <span className="text-sm font-medium text-zinc-800">How it was measured (optional)</span>
          <input className={input} maxLength={300} value={v.note} placeholder="e.g. Owner's estimate, last 6 months of 2026" onChange={(e) => setV({ ...v, note: e.target.value })} />
          {result?.fieldErrors?.note ? <span className="block text-xs text-red-700">{result.fieldErrors.note}</span> : null}
        </label>
      </div>
      <div className="mt-3 flex items-center gap-3">
        <button type="button" onClick={save} disabled={busy} className="rounded-md bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-50">
          {busy ? "Saving…" : "Save baseline"}
        </button>
        {result ? (
          <p role={result.ok ? "status" : "alert"} className={`text-sm ${result.ok ? "text-emerald-800" : "text-red-700"}`}>
            {result.ok ? "Baseline saved." : result.reference ? `${result.message} (reference ${result.reference})` : result.message}
          </p>
        ) : null}
      </div>
    </details>
  );
}
