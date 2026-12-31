import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { requireRole } from "@/lib/auth";
import { createServiceClient } from "@/lib/supabase/admin";
import { createUserClient } from "@/lib/supabase/server";
import { ReassignAllForm } from "./reassign-all-form";

export const metadata: Metadata = { title: "Team · Proposals" };

type Person = { id: string; full_name: string; email: string; roles: string[]; is_active: boolean };

async function Team() {
  await requireRole("manager");
  const supabase = await createUserClient();
  // Managers see every proposal under row-level security; only owner and status are read here.
  const [{ data: proposals, error: pErr }, { data: people, error: uErr }] = await Promise.all([
    supabase.from("proposals").select("owner_id, status"),
    createServiceClient().from("profiles").select("id, full_name, email, roles, is_active").order("full_name"),
  ]);
  if (pErr) throw pErr;
  if (uErr) throw uErr;

  const counts = new Map<string, { total: number; open: number }>();
  for (const p of proposals ?? []) {
    const c = counts.get(p.owner_id as string) ?? { total: 0, open: 0 };
    c.total++;
    if (!["archived", "superseded"].includes(p.status as string)) c.open++;
    counts.set(p.owner_id as string, c);
  }
  const all = (people ?? []) as Person[];
  const shown = all.filter((u) => u.roles.includes("salesperson") || counts.has(u.id));
  const targets = all.filter((u) => u.is_active && u.roles.includes("salesperson")).map((u) => ({ id: u.id, name: u.full_name }));
  const sources = shown.filter((u) => (counts.get(u.id)?.total ?? 0) > 0).map((u) => ({
    id: u.id,
    name: `${u.full_name}${u.is_active ? "" : " (disabled)"} · ${counts.get(u.id)!.total}`,
  }));

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-zinc-200 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="text-xs uppercase tracking-wide text-zinc-500">
            <tr className="border-b border-zinc-100">
              <th scope="col" className="px-5 py-2 font-medium">Person</th>
              <th scope="col" className="px-3 py-2 font-medium">Account</th>
              <th scope="col" className="px-5 py-2 text-right font-medium">Proposals</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-100">
            {shown.map((u) => {
              const c = counts.get(u.id);
              return (
                <tr key={u.id}>
                  <td className="px-5 py-3">
                    <div className="font-medium text-zinc-900">{u.full_name}</div>
                    <div className="text-xs text-zinc-500">{u.roles.join(" · ") || "no role"}</div>
                  </td>
                  <td className="px-3 py-3">
                    {u.is_active ? (
                      <span className="text-emerald-700">Active</span>
                    ) : (
                      <span className="font-medium text-red-700">Disabled</span>
                    )}
                  </td>
                  <td className="px-5 py-3 text-right text-zinc-700">
                    {c ? (
                      <Link href={`/?owner=${u.id}`} className="hover:underline">
                        {c.total} ({c.open} not archived)
                      </Link>
                    ) : (
                      "0"
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <section aria-labelledby="ra-h" className="rounded-xl border border-zinc-200 bg-white p-5">
        <h2 id="ra-h" className="text-base font-semibold text-zinc-900">
          Reassign all of someone’s proposals
        </h2>
        <p className="mt-1 text-sm text-zinc-600">
          For example when a salesperson leaves. Every proposal moves to the new owner, who is alerted for each. Versions already submitted keep their signature
          and reply-to address. Proposals with a send in progress or unconfirmed are skipped until it is resolved. To move one proposal, use Reassign on its page.
        </p>
        <div className="mt-4">
          <ReassignAllForm sources={sources} targets={targets} />
        </div>
      </section>
    </div>
  );
}

export default function TeamPage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">Team</h1>
        <p className="mt-1 text-sm text-zinc-600">Who owns which proposals. Accounts are created in the Supabase dashboard for now.</p>
      </div>
      <Suspense fallback={<div className="h-48 animate-pulse rounded-xl bg-zinc-100" aria-label="Loading team" />}>
        <Team />
      </Suspense>
    </div>
  );
}
