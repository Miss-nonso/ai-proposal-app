"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { useConfirm } from "@/components/confirm-dialog";
import { restoreProposal } from "../../proposals/removal-actions";

export function RestoreButton({ proposalId, reference }: { proposalId: string; reference: string }) {
  const ask = useConfirm();
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const inFlight = useRef(false);
  return (
    <div className="shrink-0 space-y-1 sm:text-right">
      <button
        type="button"
        className="rounded-md border border-zinc-300 px-3 py-1.5 text-sm hover:bg-zinc-50 disabled:opacity-50"
        disabled={busy}
        onClick={async () => {
          if (inFlight.current) return;
          const ok = await ask({
            title: `Restore ${reference}?`,
            body: "It comes back to the register and its owner. A cancelled review or approval stays cancelled, and its private link stays off.",
            confirmLabel: "Restore",
          });
          if (!ok) return;
          inFlight.current = true;
          setBusy(true);
          setMsg(null);
          try {
            const r = await restoreProposal({ proposalId });
            setMsg({ ok: r.ok, text: r.reference ? `${r.message} (reference ${r.reference})` : r.message });
            if (r.ok || r.stale) startTransition(() => router.refresh());
          } catch {
            setMsg({ ok: false, text: "Couldn’t reach the server. Reload the page to see whether anything changed." });
          } finally {
            inFlight.current = false;
            setBusy(false);
          }
        }}
      >
        Restore
      </button>
      {msg ? (
        <p role={msg.ok ? "status" : "alert"} className={`text-sm ${msg.ok ? "text-emerald-800" : "text-red-700"}`}>
          {msg.text}
        </p>
      ) : null}
    </div>
  );
}
