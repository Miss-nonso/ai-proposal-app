"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";

/**
 * The app's own confirmation box (replaces window.confirm, which some browsers
 * block or style badly). Built on <dialog>.showModal(): focus stays inside,
 * Escape cancels, and the page behind can't be clicked.
 *
 *   const confirm = useConfirm();
 *   if (!(await confirm({ title: "Archive this proposal?", confirmLabel: "Archive", danger: true }))) return;
 */
export type ConfirmOptions = {
  title: string;
  body?: string;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
};

type Ask = (opts: ConfirmOptions) => Promise<boolean>;

const ConfirmContext = createContext<Ask | null>(null);

export function useConfirm(): Ask {
  const ask = useContext(ConfirmContext);
  if (!ask) throw new Error("useConfirm needs <ConfirmProvider> above it");
  return ask;
}

export function ConfirmProvider({ children }: { children: React.ReactNode }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const resolveRef = useRef<((ok: boolean) => void) | null>(null);
  const [opts, setOpts] = useState<ConfirmOptions | null>(null);

  const finish = useCallback((ok: boolean) => {
    const resolve = resolveRef.current;
    resolveRef.current = null;
    dialogRef.current?.close();
    setOpts(null);
    resolve?.(ok);
  }, []);

  const ask = useCallback<Ask>(
    (o) =>
      new Promise<boolean>((resolve) => {
        // A second request while one is open answers the first with "no".
        resolveRef.current?.(false);
        resolveRef.current = resolve;
        setOpts(o);
      }),
    [],
  );

  useEffect(() => {
    const d = dialogRef.current;
    if (opts && d && !d.open) d.showModal();
  }, [opts]);

  return (
    <ConfirmContext.Provider value={ask}>
      {children}
      <dialog
        ref={dialogRef}
        aria-labelledby="confirm-title"
        aria-describedby={opts?.body ? "confirm-body" : undefined}
        onCancel={(e) => {
          e.preventDefault();
          finish(false);
        }}
        onClick={(e) => {
          // A click on the backdrop (outside the panel) cancels.
          if (e.target === e.currentTarget) finish(false);
        }}
        className="m-auto w-[calc(100%-2rem)] max-w-md rounded-xl border border-zinc-200 bg-white p-0 text-zinc-900 shadow-xl backdrop:bg-zinc-950/40 backdrop:backdrop-blur-[1px]"
      >
        {opts ? (
          <div className="p-5">
            <div className="flex items-start gap-3">
              <span
                aria-hidden
                className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-semibold ${
                  opts.danger ? "bg-red-100 text-red-700" : "bg-zinc-100 text-zinc-700"
                }`}
              >
                {opts.danger ? "!" : "?"}
              </span>
              <div className="min-w-0">
                <h2 id="confirm-title" className="text-base font-semibold leading-6">
                  {opts.title}
                </h2>
                {opts.body ? (
                  <p id="confirm-body" className="mt-1.5 text-sm leading-6 text-zinc-600">
                    {opts.body}
                  </p>
                ) : null}
              </div>
            </div>
            <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button
                type="button"
                autoFocus={opts.danger}
                onClick={() => finish(false)}
                className="rounded-md border border-zinc-300 bg-white px-3.5 py-2 text-sm font-medium text-zinc-800 hover:bg-zinc-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-zinc-900 focus-visible:ring-offset-2"
              >
                {opts.cancelLabel ?? "Cancel"}
              </button>
              <button
                type="button"
                autoFocus={!opts.danger}
                onClick={() => finish(true)}
                className={`rounded-md px-3.5 py-2 text-sm font-semibold text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 ${
                  opts.danger ? "bg-red-700 hover:bg-red-800 focus-visible:ring-red-700" : "bg-zinc-900 hover:bg-zinc-700 focus-visible:ring-zinc-900"
                }`}
              >
                {opts.confirmLabel}
              </button>
            </div>
          </div>
        ) : null}
      </dialog>
    </ConfirmContext.Provider>
  );
}
