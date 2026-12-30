import Link from "next/link";
import { hasRole, requireUser } from "@/lib/auth";

export async function AppHeader() {
  const user = await requireUser();

  const links = [
    { href: "/", label: "Register", show: true },
    { href: "/approvals", label: "Approvals", show: hasRole(user, "manager") },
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
          <span className="hidden text-zinc-600 sm:inline">
            {user.fullName}
            <span className="ml-2 text-xs text-zinc-400">{user.roles.join(" · ")}</span>
          </span>
          <form action="/auth/signout" method="post">
            <button
              type="submit"
              className="rounded-md border border-zinc-300 px-2.5 py-1.5 text-zinc-700 hover:bg-zinc-50"
            >
              Sign out
            </button>
          </form>
        </div>
      </div>
    </header>
  );
}
