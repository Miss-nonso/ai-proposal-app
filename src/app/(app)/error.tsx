"use client";

export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div role="alert" className="mx-auto max-w-lg rounded-xl border border-red-200 bg-white p-6">
      <h1 className="text-lg font-semibold text-red-800">This page could not be loaded</h1>
      <p className="mt-2 text-sm text-zinc-700">
        Nothing was changed. If the database is unavailable, nothing can be saved or sent until it
        is back. Try again, and if it keeps happening, give your administrator the reference below.
      </p>
      {error.digest ? (
        <p className="mt-3 font-mono text-xs text-zinc-600">Reference: {error.digest}</p>
      ) : null}
      <button
        type="button"
        onClick={reset}
        className="mt-4 rounded-md bg-zinc-900 px-3 py-1.5 text-sm font-semibold text-white hover:bg-zinc-800"
      >
        Try again
      </button>
    </div>
  );
}
