import Link from "next/link";
import { SignOutForm } from "@/components/sign-out-form";
import { hasRole, requireUserWithClient } from "@/lib/auth";

export async function AppHeader() {
  const { user, supabase } = await requireUserWithClient();
  // Unread alerts; the header still renders if this count can't be read.
  const { count } = await supabase.from("alerts").select("id", { count: "exact", head: true }).is("read_at", null);
  const unread = count ?? 0;

  const links = [
    { href: "/", label: "Register", show: true },
    { href: "/approvals", label: "Approvals", show: hasRole(user, "manager") },
    { href: "/team", label: "Team", show: hasRole(user, "manager") },
    { href: "/metrics", label: "Metrics", show: hasRole(user, "manager") },
    { href: "/admin/content", label: "Content", show: hasRole(user, "admin") },
    { href: "/admin", label: "Admin", show: hasRole(user, "admin") },
  ].filter((l) => l.show);

  return (
    <header className="border-b border-zinc-200 bg-white">
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
        <nav className="flex items-center gap-1 text-sm">
          <span className="mr-3 font-semibold text-zinc-900">Proposals</span>
          {links.map((l) => (
            <Link
              key={l.href}
              href={l.href}
              className="rounded-md px-2.5 py-1.5 text-zinc-700 hover:bg-zinc-100 hover:text-zinc-900"
            >
              {l.label}
            </Link>
          ))}
        </nav>
        <div className="flex items-center gap-3 text-sm">
          <Link
            href="/alerts"
            className={`rounded-md px-2.5 py-1.5 ${unread ? "bg-amber-100 font-medium text-amber-900 hover:bg-amber-200" : "text-zinc-700 hover:bg-zinc-100"}`}
            aria-label={unread ? `Alerts, ${unread} unread` : "Alerts"}
          >
            Alerts{unread ? ` (${unread})` : ""}
          </Link>
          <Link href="/account/password" className="text-zinc-700 hover:text-zinc-900">
            Password
          </Link>
          <span className="hidden text-zinc-600 sm:inline">
            {user.fullName}
            <span className="ml-2 text-xs text-zinc-400">{user.roles.join(" · ")}</span>
          </span>
          <SignOutForm>
            <button
              type="submit"
              className="rounded-md border border-zinc-300 px-2.5 py-1.5 text-zinc-700 hover:bg-zinc-50"
            >
              Sign out
            </button>
          </SignOutForm>
        </div>
      </div>
    </header>
  );
}
