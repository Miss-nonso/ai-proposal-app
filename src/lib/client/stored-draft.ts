"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Keeps what someone has typed into a form (but not yet submitted) in this
 * browser, so a refresh, a crash or moving to another page doesn't lose it.
 *
 * - Per-browser convenience only: the server copy is always the source of truth,
 *   and every submit is still checked on the server.
 * - Never use it for passwords or other secrets.
 * - Call `clear()` after a successful submit (or a deliberate cancel).
 * - Entries expire after 7 days.
 */

const PREFIX = "draft:v1:";
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

type Stored<T> = { v: T; at: number };

export function readStoredDraft<T>(key: string): T | null {
  try {
    const raw = window.localStorage.getItem(PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Stored<T>;
    if (!parsed || typeof parsed.at !== "number" || Date.now() - parsed.at > MAX_AGE_MS) {
      window.localStorage.removeItem(PREFIX + key);
      return null;
    }
    return parsed.v;
  } catch {
    return null;
  }
}

export function writeStoredDraft<T>(key: string, v: T) {
  try {
    window.localStorage.setItem(PREFIX + key, JSON.stringify({ v, at: Date.now() } satisfies Stored<T>));
  } catch {
    /* storage full or blocked: typing still works, it just isn't kept */
  }
}

export function clearStoredDraft(key: string) {
  try {
    window.localStorage.removeItem(PREFIX + key);
  } catch {
    /* ignore */
  }
}

/** Removes expired entries left by forms that were never submitted. Cheap; run once per page load. */
export function sweepStoredDrafts() {
  try {
    const now = Date.now();
    for (let i = window.localStorage.length - 1; i >= 0; i--) {
      const k = window.localStorage.key(i);
      if (!k?.startsWith(PREFIX)) continue;
      try {
        const at = (JSON.parse(window.localStorage.getItem(k) ?? "null") as Stored<unknown> | null)?.at;
        if (typeof at !== "number" || now - at > MAX_AGE_MS) window.localStorage.removeItem(k);
      } catch {
        window.localStorage.removeItem(k);
      }
    }
  } catch {
    /* ignore */
  }
}

/**
 * useState that survives a refresh. `key` null turns storage off (e.g. read-only
 * views). The first render always uses `initial` (it matches the server render);
 * a kept value is applied straight after, and `restored` becomes true.
 * A value equal to `initial` is not kept.
 */
export function useStoredDraft<T>(key: string | null, initial: T) {
  const [value, setValue] = useState<T>(initial);
  const [restored, setRestored] = useState(false);
  const initialJson = useRef(JSON.stringify(initial));
  const loadedKey = useRef<string | null>(null);

  useEffect(() => {
    if (!key || loadedKey.current === key) return;
    loadedKey.current = key;
    const kept = readStoredDraft<T>(key);
    if (kept !== null && JSON.stringify(kept) !== initialJson.current) {
      queueMicrotask(() => {
        setValue(kept);
        setRestored(true);
      });
    }
  }, [key]);

  const set = useCallback(
    (next: T | ((prev: T) => T)) => {
      setValue((prev) => {
        const v = typeof next === "function" ? (next as (p: T) => T)(prev) : next;
        if (key) {
          if (JSON.stringify(v) === initialJson.current) clearStoredDraft(key);
          else writeStoredDraft(key, v);
        }
        return v;
      });
    },
    [key],
  );

  const clear = useCallback(
    (resetTo?: T) => {
      if (key) clearStoredDraft(key);
      setRestored(false);
      if (resetTo !== undefined) setValue(resetTo);
    },
    [key],
  );

  return { value, set, clear, restored };
}

/**
 * Short fingerprint of a saved value, for use in a draft key: when the saved
 * value changes (someone else saved), drafts typed against the old value are
 * no longer offered.
 */
export function fingerprint(value: unknown): string {
  const s = JSON.stringify(value) ?? "";
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

/**
 * Removes every unsaved-form copy (and the intake form's own backups) from this
 * browser. Run on a deliberate sign-out, so a shared computer keeps no client text.
 */
export function clearAllStoredDrafts() {
  try {
    for (let i = window.localStorage.length - 1; i >= 0; i--) {
      const k = window.localStorage.key(i);
      if (k && (k.startsWith(PREFIX) || k.startsWith("proposal-intake-backup:"))) window.localStorage.removeItem(k);
    }
  } catch {
    /* ignore */
  }
}
