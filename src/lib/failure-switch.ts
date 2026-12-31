/**
 * The admin failure switch (testing only). The database stores
 * { targets, expires_at } and checks it with failure_active(); it is "on"
 * only while expires_at is in the future, so it switches itself off.
 */

/** Targets offered in the admin switch (SMTP has no webhooks, so "webhook" is not offered). */
export const FAILURE_TARGETS = ["ai", "pdf", "approval", "logging", "email", "email_unconfirmed"] as const;
export type FailureTarget = (typeof FAILURE_TARGETS)[number];

export const FAILURE_TARGET_LABELS: Record<string, string> = {
  ai: "AI generation",
  pdf: "PDF creation",
  approval: "Approval saving",
  logging: "Event logging",
  email: "Email sending",
  email_unconfirmed: "Email outcome lost after hand-over",
  webhook: "Delivery webhooks",
};

export const FAILURE_SWITCH_MAX_MINUTES = 15;

export type FailureSwitchState = { active: boolean; targets: string[]; expiresAt: string | null };

export function failureSwitchState(value: unknown, now: Date = new Date()): FailureSwitchState {
  const v = (value ?? {}) as { targets?: unknown; expires_at?: unknown };
  const targets = Array.isArray(v.targets) ? v.targets.filter((t): t is string => typeof t === "string") : [];
  const expiresAt = typeof v.expires_at === "string" ? v.expires_at : null;
  const active = targets.length > 0 && expiresAt !== null && Date.parse(expiresAt) > now.getTime();
  return { active, targets: active ? targets : [], expiresAt: active ? expiresAt : null };
}
