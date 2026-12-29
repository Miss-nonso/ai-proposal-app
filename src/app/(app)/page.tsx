import { Suspense } from "react";
import { hasRole, requireUser } from "@/lib/auth";

async function Welcome() {
  const user = await requireUser();
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">
          Welcome, {user.fullName.split(" ")[0]}
        </h1>
        <p className="mt-1 text-sm text-zinc-600">
          Signed in as {user.email} · {user.roles.join(", ")}
        </p>
      </div>
      <div className="rounded-xl border border-dashed border-zinc-300 bg-white p-6 text-sm text-zinc-600">
        <p className="font-medium text-zinc-800">Proposal register</p>
        <p className="mt-1">
          New proposals, drafting and the searchable register are being built next (Checkpoints
          1.2–1.6).
          {hasRole(user, "manager") ? " The approval queue will appear here for managers." : ""}
        </p>
      </div>
    </div>
  );
}

export default function HomePage() {
  return (
    <Suspense fallback={<div className="h-24" aria-hidden />}>
      <Welcome />
    </Suspense>
  );
}
