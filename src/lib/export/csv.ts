/**
 * CSV for spreadsheets (RFC 4180, CRLF, UTF-8 with a byte-order mark so Excel
 * reads accents correctly).
 *
 * Formula injection: a cell a spreadsheet would run as a formula (one that
 * starts with =, +, -, @, a tab or a carriage return, after any leading
 * spaces) gets a leading apostrophe, so it is shown as text. Client names,
 * summaries and reasons are typed by people and can't be trusted.
 */

const FORMULA_START = /^[\s ]*[=+\-@\t\r＝＋－＠]/;

export type Cell = string | number | boolean | null | undefined;

export function csvCell(value: Cell): string {
  if (value === null || value === undefined) return '""';
  let s = typeof value === "string" ? value : String(value);
  // Numbers we produce ourselves are safe; anything typed by a person is checked.
  if (typeof value === "string" && FORMULA_START.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

export function toCsv(header: string[], rows: Cell[][]): string {
  const lines = [header, ...rows].map((r) => r.map(csvCell).join(","));
  return `﻿${lines.join("\r\n")}\r\n`;
}

/** Integer cents to a plain decimal string ("1234.50"); empty when null. */
export function centsToDecimal(cents: number | null | undefined): string {
  if (cents === null || cents === undefined || !Number.isFinite(cents)) return "";
  const neg = cents < 0;
  const abs = Math.abs(Math.trunc(cents));
  return `${neg ? "-" : ""}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

/** "2026-12-31 14:05" in the given time zone. */
export function formatLocalDateTime(iso: string | null | undefined, timeZone: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(d)
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}

/** File-name-safe date stamp, e.g. "2026-12-31". */
export function fileStamp(timeZone: string, now = new Date()): string {
  return formatLocalDateTime(now.toISOString(), timeZone).slice(0, 10);
}
