"use client";

import { useEffect, useState } from "react";

/** Hides the banner when the switch expires (the layout isn't re-rendered on navigation). */
export function HideAfter({ until, children }: { until: string; children: React.ReactNode }) {
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    const ms = Math.max(0, Date.parse(until) - Date.now());
    const t = setTimeout(() => setExpired(true), Math.min(ms, 2_147_000_000));
    return () => clearTimeout(t);
  }, [until]);
  return expired ? null : <>{children}</>;
}
