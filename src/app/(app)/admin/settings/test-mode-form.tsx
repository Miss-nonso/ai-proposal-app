"use client";

import { useConfirm } from "@/components/confirm-dialog";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { fingerprint, useStoredDraft } from "@/lib/client/stored-draft";
import { RestoredNote } from "@/components/restored-note";
import { saveTestMode } from "./actions";

/** Test mode switch and allow-list. Turning it off asks for confirmation and is logged. */
export function TestModeForm({
  enabled,
  allowlist,
  smtpReady,
  fromAddress,
}: {
  enabled: boolean;
  allowlist: string[];
  smtpReady: boolean;
  fromAddress: string | null;
}) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [on, setOn] = useState(enabled);
  // Only the address list is kept across a refresh, never the on/off switch.
  const { value: list, set: setList, clear: clearList, restored: listRestored } = useStoredDraft(`allowlist:${fingerprint(allowlist)}`, allowlist.join("\n"));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const ask = useConfirm();

  async function save() {
    if (enabled && !on && !(await ask({ title: "Turn test mode off?", body: "Approved proposals can then be emailed to real clients.", confirmLabel: "Turn test mode off", danger: true }))) return;
    setBusy(true);
    setMsg(null);
    try {
      const r = await saveTestMode({ enabled: on, allowlist: list.split(/[\s,;]+/) });
      setMsg({ ok: r.ok, text: r.reference ? `${r.message} (reference ${r.reference})` : r.message });
      if (r.ok) {
        clearList();
        startTransition(() => router.refresh());
      }
    } catch {
      setMsg({ ok: false, text: "Couldn’t reach the server. Nothing was changed." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="space-y-4 rounded-xl border border-zinc-200 bg-white p-5">
      <div>
        <h2 className="text-base font-semibold text-zinc-900">Email sending</h2>
        <p className="mt-1 text-sm text-zinc-600">
          {smtpReady ? (
            <>
              Sending is set up: emails go out from <span className="font-medium">{fromAddress}</span> over SMTP.
            </>
          ) : (
            <span className="text-red-700">Sending is not set up: the SMTP settings are missing on the server, so nothing can be sent.</span>
          )}
        </p>
      </div>
      <label className="flex items-start gap-2 text-sm text-zinc-800">
        <input type="checkbox" className="mt-0.5 h-4 w-4" checked={on} onChange={(e) => setOn(e.target.checked)} />
        <span>
          <span className="font-medium">Test mode</span> — email can only go to the addresses below, and every subject starts with “[TEST]”.
          Proposals marked Test are always limited this way.
        </span>
      </label>
      <label className="block text-sm text-zinc-800">
        Allow-list (one address per line, up to 20)
        <textarea
          value={list}
          onChange={(e) => setList(e.target.value)}
          rows={4}
          className="mt-1 w-full rounded-md border border-zinc-300 px-3 py-2 font-mono text-sm"
          placeholder="you@example.com"
        />
      </label>
      {listRestored ? <RestoredNote what="address list" onDiscard={() => clearList(allowlist.join("\n"))} /> : null}
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={save}
          disabled={busy}
          className="rounded-md bg-zinc-900 px-3 py-2 text-sm font-medium text-white hover:bg-zinc-700 disabled:opacity-50"
        >
          {busy ? "Saving…" : "Save email settings"}
        </button>
        {!on && enabled ? <span className="text-sm text-amber-800">Saving will turn test mode off.</span> : null}
      </div>
      {msg ? (
        <p role={msg.ok ? "status" : "alert"} className={`text-sm ${msg.ok ? "text-emerald-700" : "text-red-700"}`}>
          {msg.text}
        </p>
      ) : null}
    </section>
  );
}
