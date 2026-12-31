/**
 * Pure helpers for alert emails to staff (no I/O, unit-tested).
 * Alerts never carry prices; they link back to the app for details.
 */

import { appUrl } from "@/lib/app-url";

export type AlertForEmail = {
  kind: string;
  title: string;
  body: string;
  proposal_id: string | null;
  reference: string | null;
};

const oneLine = (s: string) => s.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();

export function alertEmail(a: AlertForEmail, opts: { baseUrl: string; testMode: boolean; recipientName: string }) {
  const alerts = appUrl(opts.baseUrl, "/alerts");
  const link = a.proposal_id ? appUrl(opts.baseUrl, `/proposals/${a.proposal_id}`) : alerts;
  const subject = `${opts.testMode ? "[TEST] " : ""}[Alert] ${oneLine(a.title)}`.slice(0, 250);
  const first = oneLine(opts.recipientName).split(" ")[0] || "there";
  const text = [
    `Hi ${first},`,
    oneLine(a.title),
    a.body.trim(),
    `Open it in the app: ${link}`,
    `All your alerts: ${alerts}`,
    "You get these because you own the proposal, approve proposals, or are an admin.",
  ]
    .filter(Boolean)
    .join("\n\n");
  return { subject, text };
}

/** Whether test mode lets an email go to this address. */
export function allowedInTestMode(testMode: { enabled?: boolean; allowlist?: unknown } | null, email: string): boolean {
  if (!testMode || testMode.enabled === false) return true;
  const list = Array.isArray(testMode.allowlist) ? (testMode.allowlist as string[]) : [];
  return list.includes(email.trim().toLowerCase());
}
