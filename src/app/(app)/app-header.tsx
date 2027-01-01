import Link from "next/link";
import { SignOutForm } from "@/components/sign-out-form";
import { hasRole, requireUserWithClient } from "@/lib/auth";
import { NavLinks } from "./nav-links";

export async function AppHeader() {
  const { user, supabase } = await requireUserWithClient();
  // Unread alerts; the header still renders if this count can't be read.
  const { count } = await supabase.from("alerts").select("id", { count: "exact", head: true }).is("read_at", null);
  const unread = count ?? 0;

  const links = [
    { href: "/", label: "Register", show: true },
    { href: "/approvals", label: "Approvals", show: hasRole(user, "manager") },
    { href: "/team", label: "Team", show: hasRole(user, "manager") },
    // Metrics is hidden for now (owner, 2027-01-01). Restore this line and METRICS_HIDDEN in metrics/page.tsx to bring it back.
    // { href: "/metrics", label: "Metrics", show: hasRole(user, "manager") },
    { href: "/admin/content", label: "Content", show: hasRole(user, "admin") },
    { href: "/admin", label: "Admin", show: hasRole(user, "admin") },
  ].filter((l) => l.show);

  return (
    <header className="border-b border-zinc-200 bg-white">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-2.5 sm:px-6">
        <div className="flex min-w-0 items-center gap-4">
          <Link href="/" className="shrink-0 border-r border-zinc-200 pr-4 font-semibold text-zinc-900">
            Proposals
          </Link>
          <NavLinks links={links.map(({ href, label }) => ({ href, label }))} />
        </div>
        <div className="flex items-center gap-4 text-sm">
          <Link
            href="/alerts"
            className={`rounded-md px-3 py-1.5 ${unread ? "bg-amber-100 font-medium text-amber-900 hover:bg-amber-200" : "text-zinc-700 hover:bg-zinc-100"}`}
            aria-label={unread ? `Alerts, ${unread} unread` : "Alerts"}
          >
            Alerts{unread ? ` (${unread})` : ""}
          </Link>
          <div className="flex items-center gap-3 border-l border-zinc-200 pl-4">
            <div className="hidden text-right leading-tight sm:block">
              <p className="text-zinc-800">{user.fullName}</p>
              <p className="text-xs text-zinc-500">
                {user.roles.join(" · ")} ·{" "}
                <Link href="/account/password" className="underline hover:text-zinc-800">
                  Password
                </Link>
              </p>
            </div>
            <Link href="/account/password" className="text-zinc-700 hover:text-zinc-900 sm:hidden">
              Password
            </Link>
            <SignOutForm>
              <button type="submit" className="rounded-md border border-zinc-300 px-3 py-1.5 text-zinc-700 hover:bg-zinc-50">
                Sign out
              </button>
            </SignOutForm>
          </div>
        </div>
      </div>
    </header>
  );
}
