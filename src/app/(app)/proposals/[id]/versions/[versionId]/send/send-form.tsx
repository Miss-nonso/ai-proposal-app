"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { sendVersion } from "../../../../send-actions";

/** One button; it disables itself, and the server returns the first send if asked twice. */
export function SendForm({ versionId, pdfSha256, backHref }: { versionId: string; pdfSha256: string; backHref: string }) {
  const [busy, setBusy] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [result, setResult] = useState<{ tone: "ok" | "warn" | "error"; text: string } | null>(null);
  const inFlight = useRef(false);

  async function send() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setResult(null);
    try {
      const r = await sendVersion({ versionId, pdfSha256 });
      const tone = r.ok ? "ok" : r.state === "not_confirmed" || r.state === "already" || r.state === "sending" ? "warn" : "error";
      const ref = "reference" in r && r.reference && !r.message.includes(r.reference) ? ` (reference ${r.reference})` : "";
      setResult({ tone, text: `${r.message}${ref}` });
    } catch {
      setResult({
        tone: "warn",
        text: "Couldn’t reach the server, so the result is unknown. Reload the version page to see whether it was sent before trying again.",
      });
    } finally {
      setBusy(false);
    }
  }

  if (result) {
    const cls =
      result.tone === "ok"
        ? "border-emerald-200 bg-emerald-50 text-emerald-900"
        : result.tone === "warn"
          ? "border-amber-200 bg-amber-50 text-amber-950"
          : "border-red-200 bg-red-50 text-red-900";
    return (
      <div className="space-y-3">
        <p role={result.tone === "ok" ? "status" : "alert"} className={`rounded-lg border p-3 text-sm ${cls}`}>
          {result.text}
        </p>
        <Link href={backHref} className="inline-block rounded-md border border-zinc-300 px-3 py-2 text-sm hover:bg-zinc-50">
          Back to the version
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <label className="flex items-start gap-2 text-sm text-zinc-800">
        <input type="checkbox" className="mt-0.5 h-4 w-4" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
        I checked the recipient, amounts, subject and file above.
      </label>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={send}
          disabled={!confirmed || busy}
          className="rounded-md bg-emerald-700 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-800 disabled:opacity-50"
        >
          {busy ? "Sending…" : "Send now"}
        </button>
        <Link href={backHref} className="rounded-md border border-zinc-300 px-3 py-2 text-sm hover:bg-zinc-50">
          Cancel
        </Link>
      </div>
      {busy ? <p className="text-xs text-zinc-500">Don’t close this page until the result shows.</p> : null}
    </div>
  );
}
