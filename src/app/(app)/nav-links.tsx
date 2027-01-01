"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

/** Main navigation; the current section is highlighted. Scrolls sideways on narrow screens. */
export function NavLinks({ links }: { links: { href: string; label: string }[] }) {
  const path = usePathname();
  // The longest matching link wins, so /admin/content highlights "Content", not "Admin".
  const current = links
    .filter((l) => (l.href === "/" ? path === "/" || path.startsWith("/proposals") : path === l.href || path.startsWith(`${l.href}/`)))
    .sort((a, b) => b.href.length - a.href.length)[0]?.href;
  return (
    <nav aria-label="Main" className="-mx-1 flex min-w-0 items-center gap-1 overflow-x-auto px-1 text-sm">
      {links.map((l) => {
        const active = l.href === current;
        return (
          <Link
            key={l.href}
            href={l.href}
            aria-current={active ? "page" : undefined}
            className={`shrink-0 rounded-md px-3 py-1.5 ${active ? "bg-zinc-900 font-medium text-white" : "text-zinc-700 hover:bg-zinc-100 hover:text-zinc-900"}`}
          >
            {l.label}
          </Link>
        );
      })}
    </nav>
  );
}
