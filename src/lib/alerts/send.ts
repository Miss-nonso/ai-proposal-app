import "server-only";
import { serverEnv } from "@/lib/env";
import { fromHeader, addressHeader, smtpErrorDetail, type SmtpErrorLike } from "@/lib/email/format";
import { sendEmail, smtpConfig } from "@/lib/email/smtp";
import { reportError } from "@/lib/errors";
import { createServiceClient } from "@/lib/supabase/admin";
import { alertEmail, allowedInTestMode } from "./content";

type Claimed = {
  id: string;
  kind: string;
  title: string;
  body: string;
  created_at: string;
  proposal_id: string | null;
  reference: string | null;
  recipient_email: string;
  recipient_name: string;
};

export type AlertEmailRun = { claimed: number; sent: number; failed: number; skipped: number; configured: boolean };

/**
 * Sends waiting alert emails (claimed in the database first, so two runs never
 * send the same one). Each outcome is recorded; an unclear one is never retried.
 */
export async function sendPendingAlertEmails(limit = 20): Promise<AlertEmailRun> {
  const run: AlertEmailRun = { claimed: 0, sent: 0, failed: 0, skipped: 0, configured: true };
  const cfg = smtpConfig();
  if (!cfg) return { ...run, configured: false };
  const admin = createServiceClient();

  const [{ data: rows, error }, { data: settings, error: sErr }] = await Promise.all([
    admin.rpc("claim_alert_emails", { p_limit: limit }),
    admin.from("app_settings").select("key, value").in("key", ["test_mode", "business_profile"]),
  ]);
  if (error) throw error;
  const claimed = (rows ?? []) as Claimed[];
  run.claimed = claimed.length;
  if (!claimed.length) return run;

  const finish = async (id: string, outcome: "sent" | "failed" | "skipped", err: string) => {
    const { error: fErr } = await admin.rpc("finish_alert_email", { p_alert_id: id, p_outcome: outcome, p_error: err });
    if (fErr) await reportError(fErr, { area: "alerts.email.finish", details: { alertId: id, outcome } });
  };
  if (sErr) {
    // Without the test-mode setting we can't know who may receive email: send nothing.
    await reportError(sErr, { area: "alerts.email.settings" });
    for (const a of claimed) await finish(a.id, "failed", "Settings could not be read; not sent");
    run.failed = claimed.length;
    return run;
  }
  const testMode = (settings?.find((r) => r.key === "test_mode")?.value ?? { enabled: true, allowlist: [] }) as { enabled?: boolean; allowlist?: unknown };
  const company = String((settings?.find((r) => r.key === "business_profile")?.value as { company_name?: string } | undefined)?.company_name ?? "");
  const baseUrl = serverEnv().APP_BASE_URL;

  for (const a of claimed) {
    if (!allowedInTestMode(testMode, a.recipient_email)) {
      await finish(a.id, "skipped", "Test mode: the recipient is not on the allow-list");
      run.skipped++;
      continue;
    }
    const mail = alertEmail(a, { baseUrl, testMode: testMode.enabled !== false, recipientName: a.recipient_name });
    try {
      await sendEmail(cfg, {
        from: fromHeader("Proposal alerts", company, cfg.from),
        to: addressHeader(a.recipient_name, a.recipient_email),
        replyTo: cfg.from,
        subject: mail.subject,
        text: mail.text,
        headers: { "X-Alert-Id": a.id, "X-Alert-Kind": a.kind },
      });
      await finish(a.id, "sent", "");
      run.sent++;
    } catch (err) {
      const detail = smtpErrorDetail(err as SmtpErrorLike);
      await reportError(err, { area: "alerts.email.send", details: { alertId: a.id, kind: a.kind, smtp: detail } });
      await finish(a.id, "failed", detail);
      run.failed++;
    }
  }
  return run;
}
