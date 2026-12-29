import Link from "next/link";
import { Suspense } from "react";
import { hasRole, requireUserWithClient } from "@/lib/auth";
import { STATUS_LABELS } from "@/lib/proposals/status";
import { createProposal } from "./proposals/actions";

const ERRORS: Record<string, string> = {
  create_failed: "The proposal could not be created. Try again.",
  not_salesperson: "Only salespeople can create proposals.",
};

async function Home({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { user, supabase } = await requireUserWithClient();
  const sp = await searchParams;
  const errorKey = typeof sp.error === "string" ? sp.error : null;
  const ref = typeof sp.ref === "string" && /^ERR-[A-Z0-9]{6,12}$/.test(sp.ref) ? sp.ref : null;

  const [{ data: proposals, error }, { data: tz }] = await Promise.all([
    supabase
      .from("proposals")
      .select("id, reference, company_name, status, is_test, updated_at, owner_id")
      .neq("status", "archived")
      .order("updated_at", { ascending: false })
      .limit(25),
    supabase.from("app_settings").select("value").eq("key", "business_timezone").maybeSingle(),
  ]);
  if (error) throw error;
  const timeZone = typeof tz?.value === "string" ? tz.value : "Africa/Lagos";
  const canCreate = hasRole(user, "salesperson");

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">Welcome, {user.fullName.split(" ")[0]}</h1>
          <p className="mt-1 text-sm text-zinc-600">
            Signed in as {user.email} · {user.roles.join(", ")}
          </p>
        </div>
        {canCreate ? (
          <form action={createProposal} className="flex items-center gap-3">
            <label className="flex items-center gap-1.5 text-sm text-zinc-700">
              <input type="checkbox" name="is_test" className="h-4 w-4 rounded border-zinc-300" />
              Test proposal
            </label>
            <button type="submit" className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-700">
              New proposal
            </button>
          </form>
        ) : null}
      </div>

      {errorKey && ERRORS[errorKey] ? (
        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900">
          {ERRORS[errorKey]}
          {ref ? ` (reference ${ref})` : ""}
        </p>
      ) : null}

      <div className="rounded-xl border border-zinc-200 bg-white">
        <div className="border-b border-zinc-100 px-5 py-3">
          <h2 className="text-sm font-semibold text-zinc-900">
            {hasRole(user, "manager") ? "Recent proposals" : "Your proposals"}
          </h2>
          <p className="text-xs text-zinc-500">The full searchable register comes in Checkpoint 1.6.</p>
        </div>
        {(proposals ?? []).length === 0 ? (
          <p className="px-5 py-6 text-sm text-zinc-500">No proposals yet.</p>
        ) : (
          <ul className="divide-y divide-zinc-100">
            {(proposals ?? []).map((p) => (
              <li key={p.id}>
                <Link href={`/proposals/${p.id}`} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 hover:bg-zinc-50">
                  <span className="min-w-0">
                    <span className="font-mono text-xs text-zinc-500">{p.reference}</span>{" "}
                    <span className="text-sm font-medium text-zinc-900">{p.company_name || "Untitled"}</span>
                    {p.is_test ? <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">TEST</span> : null}
                  </span>
                  <span className="flex items-center gap-3 text-xs text-zinc-500">
                    <span className="rounded-full bg-zinc-100 px-2 py-0.5 font-medium text-zinc-700">{STATUS_LABELS[p.status] ?? p.status}</span>
                    {new Date(p.updated_at).toLocaleString("en-GB", { timeZone, dateStyle: "medium", timeStyle: "short" })}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

export default function HomePage({ searchParams }: PageProps<"/">) {
  return (
    <Suspense fallback={<div className="h-24" aria-hidden />}>
      <Home searchParams={searchParams} />
    </Suspense>
  );
}
