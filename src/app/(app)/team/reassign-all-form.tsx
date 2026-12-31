"use client";

import { useConfirm } from "@/components/confirm-dialog";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { useStoredDraft } from "@/lib/client/stored-draft";
import { reassignAll } from "../proposals/outcome-actions";

const field = "w-full rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-sm";
const labelCls = "block text-xs font-medium text-zinc-600";

export function ReassignAllForm({ sources, targets }: { sources: Array<{ id: string; name: string }>; targets: Array<{ id: string; name: string }> }) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const { value: form, set: setForm, clear: clearForm } = useStoredDraft("reassign-all", { from: "", to: "", note: "" });
  const { from, to, note } = form;
  const setFrom = (v: string) => setForm((f) => ({ ...f, from: v }));
  const setTo = (v: string) => setForm((f) => ({ ...f, to: v }));
  const setNote = (v: string) => setForm((f) => ({ ...f, note: v }));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const inFlight = useRef(false);
  const ask = useConfirm();

  if (!sources.length) return <p className="text-sm text-zinc-500">Nobody owns any proposals yet.</p>;

  async function submit() {
    if (inFlight.current) return;
    const fromName = sources.find((s) => s.id === from)?.name.replace(/ · \d+$/, "") ?? "this person";
    const toName = targets.find((t) => t.id === to)?.name ?? "the new owner";
    const ok = await ask({
      title: `Move every proposal owned by ${fromName} to ${toName}?`,
      body: "This is logged and can only be undone by reassigning again. Sends in progress are skipped.",
      confirmLabel: "Reassign all",
    });
    if (!ok) return;
    inFlight.current = true;
    setBusy(true);
    setMsg(null);
    try {
      const r = await reassignAll({ from, to, note });
      setMsg({ tone: r.ok ? "ok" : "error", text: r.reference ? `${r.message} (reference ${r.reference})` : r.message });
      if (r.ok) {
        clearForm({ from: "", to, note });
        startTransition(() => router.refresh());
      }
    } catch {
      setMsg({ tone: "error", text: "Couldn’t reach the server. Reload the page to see whether anything changed." });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <div>
          <label htmlFor="ra-from" className={labelCls}>
            From
          </label>
          <select id="ra-from" value={from} onChange={(e) => setFrom(e.target.value)} className={field}>
            <option value="">Choose a person</option>
            {sources.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="ra-to2" className={labelCls}>
            To (active salesperson)
          </label>
          <select id="ra-to2" value={to} onChange={(e) => setTo(e.target.value)} className={field}>
            <option value="">Choose a salesperson</option>
            {targets
              .filter((t) => t.id !== from)
              .map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
          </select>
        </div>
        <div>
          <label htmlFor="ra-note2" className={labelCls}>
            Note (optional)
          </label>
          <input id="ra-note2" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder="e.g. Left the company" className={field} />
        </div>
      </div>
      <button
        type="submit"
        disabled={busy || !from || !to || from === to}
        className="rounded-md bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-zinc-700 disabled:opacity-50"
      >
        {busy ? "Reassigning…" : "Reassign all"}
      </button>
      {msg ? (
        <p role={msg.tone === "error" ? "alert" : "status"} className={`text-sm ${msg.tone === "error" ? "text-red-700" : "text-emerald-800"}`}>
          {msg.text}
        </p>
      ) : null}
    </form>
  );
}
