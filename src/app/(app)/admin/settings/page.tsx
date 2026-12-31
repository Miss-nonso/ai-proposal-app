import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { requireRole } from "@/lib/auth";
import { aiSettingsSchema, missingRequiredSettings, snapshotFromRows, type AiSettingsValue } from "@/lib/settings/schema";
import { createServiceClient } from "@/lib/supabase/admin";
import { createUserClient } from "@/lib/supabase/server";
import { smtpConfig } from "@/lib/email/smtp";
import { SettingsForms } from "./settings-forms";
import { ReminderForm, type ReminderSettings } from "./reminder-form";
import { TestModeForm } from "./test-mode-form";

export const metadata: Metadata = { title: "Settings · Proposals" };

const AI_DEFAULTS: AiSettingsValue = {
  daily_spend_cap_micro_usd: 3_000_000,
  drafts_per_proposal_per_day: 5,
  analyses_per_proposal_per_day: 10,
  sections_per_proposal_per_day: 20,
  analysis_model: "claude-sonnet-5-5",
  draft_model: "claude-sonnet-5-5",
  analysis_effort: "low",
  draft_effort: "low",
};

async function SettingsContent() {
  await requireRole("admin");
  const supabase = await createUserClient();
  const { data, error } = await supabase.from("app_settings").select("key, value, updated_at");
  if (error) throw error;
  const rows = data ?? [];
  const snapshot = snapshotFromRows(rows);
  const aiRaw = rows.find((r) => r.key === "ai_settings")?.value;
  const ai = aiSettingsSchema.safeParse({ ...AI_DEFAULTS, ...(aiRaw as object) });

  const missing = missingRequiredSettings(snapshot);
  const testMode = (rows.find((r) => r.key === "test_mode")?.value ?? {}) as { enabled?: boolean; allowlist?: string[] };
  const smtp = smtpConfig();
  const reminders = {
    enabled: true,
    first_after_hours: 24,
    repeat_every_hours: 24,
    backup_after_days: 2,
    approver_id: null,
    backup_approver_id: null,
    ...((rows.find((r) => r.key === "approval_reminders")?.value ?? {}) as Partial<ReminderSettings>),
  };
  // People who can approve (names only; profiles are read with the service client on this admin page).
  const { data: people, error: pErr } = await createServiceClient()
    .from("profiles")
    .select("id, full_name, roles, is_active")
    .eq("is_active", true)
    .order("full_name");
  if (pErr) throw pErr;
  const managers = (people ?? [])
    .filter((p) => (p.roles as string[]).some((r) => r === "manager" || r === "admin"))
    .map((p) => ({ id: p.id as string, name: p.full_name as string }));

  return (
    <div className="space-y-6">
      <div>
        <p className="text-sm text-zinc-500">
          <Link href="/admin" className="hover:underline">
            Admin
          </Link>{" "}
          / Settings
        </p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight text-zinc-900">Settings</h1>
        <p className="mt-1 text-sm text-zinc-600">
          How the workspace runs: sending test mode, approval reminders, the approval rule, time zone and AI limits. Each change is
          logged. Company details, terms, the rate card and case studies are in the{" "}
          <Link href="/admin/content" className="font-medium text-zinc-900 underline">
            Content library
          </Link>
          .
        </p>
      </div>
      {missing.length ? (
        <p className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          Still needed before proposals can be submitted: {missing.join(", ")} (set in the{" "}
          <Link href="/admin/content" className="underline">
            Content library
          </Link>
          ).
        </p>
      ) : null}
      <TestModeForm
        enabled={testMode.enabled !== false}
        allowlist={Array.isArray(testMode.allowlist) ? testMode.allowlist : []}
        smtpReady={smtp !== null}
        fromAddress={smtp?.from ?? null}
      />
      <ReminderForm value={reminders} managers={managers} />
      <SettingsForms snapshot={snapshot} ai={ai.success ? ai.data : AI_DEFAULTS} />
    </div>
  );
}

export default function SettingsPage() {
  return (
    <Suspense fallback={<div className="h-40" aria-hidden />}>
      <SettingsContent />
    </Suspense>
  );
}
