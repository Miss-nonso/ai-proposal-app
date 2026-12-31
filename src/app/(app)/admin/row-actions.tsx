"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { resolveError, retryAlertEmail, type RowActionResult } from "./actions";

const btn = "rounded-md border border-zinc-300 px-2.5 py-1 text-xs hover:bg-zinc-50 disabled:opacity-50";

function RowButton({ label, busyLabel, confirm, run }: { label: string; busyLabel: string; confirm: string; run: () => Promise<RowActionResult> }) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const inFlight = useRef(false);
  return (
    <div className="space-y-1">
      <button
        type="button"
        className={btn}
        disabled={busy}
        onClick={async () => {
          if (inFlight.current || !window.confirm(confirm)) return;
          inFlight.current = true;
          setBusy(true);
          setMsg(null);
          try {
            const r = await run();
            setMsg({ ok: r.ok, text: r.reference ? `${r.message} (reference ${r.reference})` : r.message });
            startTransition(() => router.refresh());
          } catch {
            setMsg({ ok: false, text: "Couldn’t reach the server. Reload the page to see whether anything changed." });
          } finally {
            inFlight.current = false;
            setBusy(false);
          }
        }}
      >
        {busy ? busyLabel : label}
      </button>
      {msg ? (
        <p role={msg.ok ? "status" : "alert"} className={`text-xs ${msg.ok ? "text-emerald-800" : "text-red-700"}`}>
          {msg.text}
        </p>
      ) : null}
    </div>
  );
}

export function ResolveErrorButton({ reference }: { reference: string }) {
  return (
    <RowButton
      label="Mark resolved"
      busyLabel="Saving…"
      confirm={`Mark ${reference} as resolved? Do this once the cause has been dealt with. It is logged.`}
      run={() => resolveError(reference)}
    />
  );
}

export function RetryAlertEmailButton({ alertId, unclear }: { alertId: string; unclear: boolean }) {
  return (
    <RowButton
      label="Send again"
      busyLabel="Sending…"
      confirm={
        unclear
          ? "This alert email had no recorded outcome, so it may already have arrived. Send it again anyway? (Internal alert to a staff member, never to a client.)"
          : "Send this alert email again? It is an internal alert to a staff member, never to a client."
      }
      run={() => retryAlertEmail(alertId)}
    />
  );
}
