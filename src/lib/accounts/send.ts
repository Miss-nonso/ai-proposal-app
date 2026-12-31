import "server-only";
import { addressHeader, fromHeader, smtpErrorDetail, type SmtpErrorLike } from "@/lib/email/format";
import { sendEmail, smtpConfig } from "@/lib/email/smtp";
import { allowedInTestMode } from "@/lib/alerts/content";
import { createServiceClient } from "@/lib/supabase/admin";

export type AccountMailContext = { company: string; timeZone: string; testMode: { enabled?: boolean; allowlist?: unknown } };

/** Company name, time zone and test mode, read with the service key. */
export async function accountMailContext(): Promise<AccountMailContext> {
  const { data, error } = await createServiceClient()
    .from("app_settings")
    .select("key, value")
    .in("key", ["test_mode", "business_profile", "business_timezone"]);
  if (error) throw error;
  const by = new Map((data ?? []).map((r) => [r.key as string, r.value as unknown]));
  const tz = by.get("business_timezone");
  return {
    company: String((by.get("business_profile") as { company_name?: string } | undefined)?.company_name ?? ""),
    timeZone: typeof tz === "string" ? tz : "Africa/Lagos",
    testMode: (by.get("test_mode") ?? { enabled: true, allowlist: [] }) as AccountMailContext["testMode"],
  };
}

export type AccountMailResult = { ok: true } | { ok: false; reason: "not_configured" | "test_mode" | "smtp"; detail?: string; error?: unknown };

/** Sends one account email (invite or reset) through the SMTP mailbox. Never logs the body. */
export async function sendAccountEmail(
  ctx: AccountMailContext,
  to: { name: string; email: string },
  mail: { subject: string; text: string },
  kind: "invite" | "reset",
): Promise<AccountMailResult> {
  const cfg = smtpConfig();
  if (!cfg) return { ok: false, reason: "not_configured" };
  if (!allowedInTestMode(ctx.testMode, to.email)) return { ok: false, reason: "test_mode" };
  try {
    await sendEmail(cfg, {
      from: fromHeader("Accounts", ctx.company, cfg.from),
      to: addressHeader(to.name, to.email),
      replyTo: cfg.from,
      subject: mail.subject,
      text: mail.text,
      headers: { "X-Account-Email": kind },
    });
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: "smtp", detail: smtpErrorDetail(err as SmtpErrorLike), error: err };
  }
}

export function testModeOn(ctx: AccountMailContext): boolean {
  return ctx.testMode.enabled !== false;
}
