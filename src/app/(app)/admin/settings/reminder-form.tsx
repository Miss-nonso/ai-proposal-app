"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { saveSetting, type SettingsResult } from "./actions";

export type ReminderSettings = {
  enabled: boolean;
  first_after_hours: number;
  repeat_every_hours: number;
  backup_after_days: number;
  approver_id: string | null;
  backup_approver_id: string | null;
};

const input = "w-full rounded-md border border-zinc-300 px-2 py-1.5 text-sm";

/** Approval reminders: when they start, how often, and who gets them. */
export function ReminderForm({ value, managers }: { value: ReminderSettings; managers: { id: string; name: string }[] }) {
  const router = useRouter();
  const [v, setV] = useState({
    ...value,
    first: String(value.first_after_hours),
    repeat: String(value.repeat_every_hours),
    backup: String(value.backup_after_days),
  });
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<SettingsResult | null>(null);
  const num = (s: string) => (/^\d+$/.test(s.trim()) ? Number(s.trim()) : Number.NaN);
  const err = (k: string) => result?.fieldErrors?.[k];

  async function save() {
    setBusy(true);
    setResult(null);
    try {
      const r = await saveSetting({
        key: "approval_reminders",
        value: {
          enabled: v.enabled,
          first_after_hours: num(v.first),
          repeat_every_hours: num(v.repeat),
          backup_after_days: num(v.backup),
          approver_id: v.approver_id || null,
          backup_approver_id: v.backup_approver_id || null,
        },
      });
      setResult(r);
      if (r.ok) router.refresh();
    } catch {
      setResult({ ok: false, message: "Couldn’t reach the server. Nothing was saved; try again." });
    } finally {
      setBusy(false);
    }
  }

  const select = (k: "approver_id" | "backup_approver_id", label: string, none: string) => (
    <label className="block space-y-1">
      <span className="text-sm font-medium text-zinc-800">{label}</span>
      <select className={input} value={v[k] ?? ""} onChange={(e) => setV({ ...v, [k]: e.target.value || null })}>
        <option value="">{none}</option>
        {managers.map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
          </option>
        ))}
      </select>
      {err(k) ? <span className="block text-xs text-red-700">{err(k)}</span> : null}
    </label>
  );
  const field = (k: "first" | "repeat" | "backup", label: string, hint: string, path: string) => (
    <label className="block space-y-1">
      <span className="text-sm font-medium text-zinc-800">{label}</span>
      <input className={input} inputMode="numeric" value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} />
      <span className="block text-xs text-zinc-500">{hint}</span>
      {err(path) ? <span className="block text-xs text-red-700">{err(path)}</span> : null}
    </label>
  );

  return (
    <section className="space-y-4 rounded-xl border border-zinc-200 bg-white p-5">
      <div>
        <h2 className="text-base font-semibold text-zinc-900">Approval reminders</h2>
        <p className="text-sm text-zinc-500">
          Checked every 5 minutes. Reminders appear under Alerts and are emailed. The person who prepared a proposal is never reminded to
          approve it (unless self-approval is on).
        </p>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={v.enabled} onChange={(e) => setV({ ...v, enabled: e.target.checked })} />
        Send approval reminders
      </label>
      <div className="grid gap-4 md:grid-cols-3">
        {field("first", "First reminder after (hours)", "1–336", "first_after_hours")}
        {field("repeat", "Then every (hours)", "1–336", "repeat_every_hours")}
        {field("backup", "Add the backup after (days)", "1–30", "backup_after_days")}
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        {select("approver_id", "Approver", "Every manager")}
        {select("backup_approver_id", "Backup approver", "No backup")}
      </div>
      <p className="text-xs text-zinc-500">
        With no named approver, every manager who can approve is reminded. If the named approver is disabled or prepared the proposal,
        everyone who can approve is reminded instead.
      </p>
      <div className="flex flex-wrap items-center gap-3 border-t border-zinc-100 pt-3">
        <button
          type="button"
          className="rounded-md bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-zinc-700 disabled:opacity-50"
          disabled={busy}
          onClick={save}
        >
          Save reminders
        </button>
        {result ? (
          <p role={result.ok ? "status" : "alert"} className={`text-sm ${result.ok ? "text-emerald-800" : "text-red-700"}`}>
            {result.ok ? "Saved." : result.message}
            {result.reference ? ` (reference ${result.reference})` : ""}
          </p>
        ) : null}
      </div>
    </section>
  );
}
