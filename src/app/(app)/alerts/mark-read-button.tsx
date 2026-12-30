"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { markAlertsRead } from "./actions";

export function MarkReadButton({ ids, label }: { ids: string[] | null; label: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="inline-flex items-center gap-2">
      <button
        type="button"
        className="rounded-md border border-zinc-300 bg-white px-2.5 py-1 text-xs hover:bg-zinc-50 disabled:opacity-50"
        disabled={busy || pending}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            const r = await markAlertsRead({ ids });
            if (!r.ok) setError(r.reference ? `${r.message} (reference ${r.reference})` : r.message);
            else startTransition(() => router.refresh());
          } catch {
            setError("Couldn’t reach the server. Try again.");
          } finally {
            setBusy(false);
          }
        }}
      >
        {label}
      </button>
      {error ? <span role="alert" className="text-xs text-red-700">{error}</span> : null}
    </span>
  );
}
