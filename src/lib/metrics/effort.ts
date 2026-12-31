/**
 * The optional "about how long did this take?" answer at submission, typed in hours ("3", "1.5", "1,5").
 * Empty means no answer. Stored as whole minutes, 5 minutes to 200 hours (the database checks again).
 */
export type HoursParse = { ok: true; minutes: number | null } | { ok: false; message: string };

export function parseHours(raw: string): HoursParse {
  const s = raw.trim().replace(",", ".");
  if (!s) return { ok: true, minutes: null };
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(s)) return { ok: false, message: "Enter hours as a number, e.g. 3 or 1.5, or leave it empty." };
  const minutes = Math.round(Number(s) * 60);
  if (minutes < 5) return { ok: false, message: "Enter at least 0.1 hours, or leave it empty." };
  if (minutes > 12000) return { ok: false, message: "Enter at most 200 hours." };
  return { ok: true, minutes };
}
