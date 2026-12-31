"use client";

import { useEffect, useRef, useState } from "react";
import { INTAKE_STATE_EVENT, type IntakeStateDetail } from "@/lib/proposals/intake-events";
import { usePanelVisible } from "./proposal-steps";

/**
 * Live PDF preview of the working proposal (watermarked draft). It reloads
 * when the saved intake or the draft text changes, after a short pause.
 */
export function PreviewPanel({ proposalId, draftVersion, initialRevision }: { proposalId: string; draftVersion: string; initialRevision: number }) {
  const [open, setOpen] = useState(true);
  const [revision, setRevision] = useState(initialRevision);
  const [nonce, setNonce] = useState(0);
  const [src, setSrc] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Don't build PDFs for a step nobody is looking at; catch up when it is shown.
  const visible = usePanelVisible();

  useEffect(() => {
    const onState = (e: Event) => {
      const d = (e as CustomEvent<IntakeStateDetail>).detail;
      if (d?.proposalId === proposalId && !d.dirty) setRevision(d.revision);
    };
    window.addEventListener(INTAKE_STATE_EVENT, onState);
    return () => window.removeEventListener(INTAKE_STATE_EVENT, onState);
  }, [proposalId]);

  // Debounced reload whenever something the PDF prints has been saved.
  useEffect(() => {
    if (!open || !visible) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      setSrc(`/api/proposals/${proposalId}/preview?r=${revision}&d=${encodeURIComponent(draftVersion)}&n=${nonce}`);
    }, 1200);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [open, visible, proposalId, revision, draftVersion, nonce]);

  return (
    <section className="space-y-3 rounded-xl border border-zinc-200 bg-white p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-zinc-900">Preview</h2>
          <p className="text-sm text-zinc-500">
            Exactly what the client will see, marked “DRAFT — not approved”. Updates a moment after each save. If it stays blank (some
            phones can’t show a PDF inside a page), use Open PDF.
          </p>
        </div>
        <div className="flex gap-2">
          {open ? (
            <button type="button" onClick={() => setNonce((n) => n + 1)} className="rounded-md border border-zinc-300 px-2.5 py-1 text-sm hover:bg-zinc-50">
              Refresh
            </button>
          ) : null}
          {src ? (
            <a href={src} target="_blank" rel="noopener" className="rounded-md border border-zinc-300 px-2.5 py-1 text-sm hover:bg-zinc-50">
              Open PDF
            </a>
          ) : null}
          <button type="button" onClick={() => setOpen((o) => !o)} className="rounded-md border border-zinc-300 px-2.5 py-1 text-sm hover:bg-zinc-50">
            {open ? "Hide" : "Show preview"}
          </button>
        </div>
      </div>
      {open ? (
        src ? (
          <iframe key={src} src={src} title="Proposal PDF preview" className="h-[80vh] min-h-[480px] w-full rounded-lg border border-zinc-200" />
        ) : (
          <div className="h-48 animate-pulse rounded-lg bg-zinc-100" aria-label="Loading preview" />
        )
      ) : null}
    </section>
  );
}
