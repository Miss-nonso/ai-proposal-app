import type { HistoryEntry } from "@/lib/content/history";

const SHOWN = 20;

/** Who changed what, when (newest first), with before and after for each field. */
export function History({ entries, timeZone }: { entries: HistoryEntry[]; timeZone: string }) {
  const fmt = (iso: string) => new Date(iso).toLocaleString("en-GB", { timeZone, dateStyle: "medium", timeStyle: "short" });
  const changes = entries.filter((e) => e.kind === "changed").length;
  return (
    <details className="rounded-lg border border-zinc-200 bg-zinc-50 px-4 py-2 text-sm">
      <summary className="cursor-pointer font-medium text-zinc-800">
        Change history ({changes} change{changes === 1 ? "" : "s"})
      </summary>
      {entries.length === 0 ? (
        <p className="py-2 text-zinc-500">No changes recorded yet.</p>
      ) : (
        <ol className="mt-2 space-y-3 pb-2">
          {entries.slice(0, SHOWN).map((e) => (
            <li key={e.id} className="border-t border-zinc-200 pt-2">
              <p className="text-zinc-700">
                <span className="font-medium text-zinc-900">{fmt(e.at)}</span> · {e.by}
                {e.kind === "start" ? " · value when history started" : e.kind === "created" ? " · created" : ""}
              </p>
              {e.changes.length ? (
                <ul className="mt-1 space-y-2">
                  {e.changes.map((c) => (
                    <li key={c.field}>
                      <p className="text-xs font-medium uppercase tracking-wide text-zinc-500">{c.label}</p>
                      <div className="mt-1 grid gap-2 sm:grid-cols-2">
                        <div className="min-w-0">
                          <p className="text-xs text-zinc-500">Before</p>
                          <p className="whitespace-pre-wrap break-words rounded border border-zinc-200 bg-white px-2 py-1 text-zinc-700">{c.before}</p>
                        </div>
                        <div className="min-w-0">
                          <p className="text-xs text-zinc-500">After</p>
                          <p className="whitespace-pre-wrap break-words rounded border border-zinc-200 bg-white px-2 py-1 text-zinc-900">{c.after}</p>
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          ))}
          {entries.length > SHOWN ? <li className="text-xs text-zinc-500">Older changes are kept but not shown here ({entries.length - SHOWN} more).</li> : null}
        </ol>
      )}
    </details>
  );
}
