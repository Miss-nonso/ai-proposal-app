"use client";

/** Shown when a form brought back unsaved changes kept in this browser. */
export function RestoredNote({ onDiscard, what = "changes" }: { onDiscard: () => void; what?: string }) {
  return (
    <p role="status" className="flex flex-wrap items-center gap-2 rounded-md bg-sky-50 px-3 py-1.5 text-xs text-sky-900">
      <span>Restored your unsaved {what} from this browser (not saved yet).</span>
      <button type="button" onClick={onDiscard} className="font-medium underline hover:no-underline">
        Discard
      </button>
    </p>
  );
}
