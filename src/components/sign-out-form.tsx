"use client";

import type { ReactNode } from "react";
import { clearAllStoredDrafts } from "@/lib/client/stored-draft";

/** Sign-out form that first wipes unsaved-form copies kept in this browser. */
export function SignOutForm({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <form action="/auth/signout" method="post" className={className} onSubmit={() => clearAllStoredDrafts()}>
      {children}
    </form>
  );
}
