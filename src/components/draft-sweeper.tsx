"use client";

import { useEffect } from "react";
import { sweepStoredDrafts } from "@/lib/client/stored-draft";

/** Clears expired unsaved-form copies from this browser once per page load. */
export function DraftSweeper() {
  useEffect(() => {
    sweepStoredDrafts();
  }, []);
  return null;
}
