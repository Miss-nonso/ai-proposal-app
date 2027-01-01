"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { hasRole, lookupCurrentUser } from "@/lib/auth";
import { reportError } from "@/lib/errors";
import { baselineSchema } from "@/lib/metrics/baseline";
import { aiSettingsSchema, businessProfileSchema, proposalTermsSchema, rateCardSchema } from "@/lib/settings/schema";
import { createServiceClient } from "@/lib/supabase/admin";
import { createUserClient } from "@/lib/supabase/server";

export type SettingsResult = { ok: boolean; message: string; fieldErrors?: Record<string, string>; reference?: string };

const SCHEMAS = {
  business_profile: businessProfileSchema,
  proposal_terms: proposalTermsSchema,
  rate_card: rateCardSchema,
  ai_settings: aiSettingsSchema,
  self_approval: z.object({ enabled: z.boolean() }),
  baseline: baselineSchema,
  approval_reminders: z.object({
    enabled: z.boolean(),
    first_after_hours: z.number().int().min(1, "At least 1 hour").max(336, "At most 336 hours (14 days)"),
    repeat_every_hours: z.number().int().min(1, "At least 1 hour").max(336, "At most 336 hours (14 days)"),
    backup_after_days: z.number().int().min(1, "At least 1 day").max(30, "At most 30 days"),
    approver_id: z.uuid().nullable(),
    backup_approver_id: z.uuid().nullable(),
  }),
  business_timezone: z.string().refine((tz) => {
    try {
      new Intl.DateTimeFormat("en-GB", { timeZone: tz });
      return true;
    } catch {
      return false;
    }
  }, "Unknown timezone"),
} as const;
type SettingKey = keyof typeof SCHEMAS;

async function requireAdmin(): Promise<{ userId: string } | SettingsResult> {
  let current: Awaited<ReturnType<typeof lookupCurrentUser>>;
  try {
    current = await lookupCurrentUser();
  } catch (err) {
    const reported = await reportError(err, { area: "settings.auth", path: "/admin/settings" });
    return { ok: false, message: "The service is unavailable. Try again shortly.", reference: reported.reference };
  }
  if (current.status === "disabled") return { ok: false, message: "Your account is disabled. Contact your administrator." };
  if (current.status !== "ok") return { ok: false, message: "You are signed out. Sign in again, then retry." };
  if (!hasRole(current.user, "admin")) return { ok: false, message: "Only an admin can change settings." };
  return { userId: current.user.id };
}

async function save(key: SettingKey, value: unknown, userId: string): Promise<SettingsResult> {
  const supabase = await createUserClient();
  const { error } = await supabase.rpc("admin_update_setting", { p_key: key, p_value: value });
  if (error) {
    if (error.code === "22023") return { ok: false, message: error.message };
    if (error.code === "42501") return { ok: false, message: "Only an admin can change settings." };
    const reported = await reportError(error, { area: `settings.${key}`, userId, path: "/admin/settings" });
    return { ok: false, message: reported.message, reference: reported.reference };
  }
  revalidatePath("/admin/settings");
  revalidatePath("/admin/content");
  revalidatePath("/metrics");
  return { ok: true, message: "Saved. New previews use it straight away; submitted versions keep the settings they were frozen with." };
}

/** Validates and saves one settings group (the database validates again and logs the change). */
export async function saveSetting(input: unknown): Promise<SettingsResult> {
  const parsed = z.object({ key: z.enum(Object.keys(SCHEMAS) as [SettingKey, ...SettingKey[]]), value: z.unknown() }).safeParse(input);
  if (!parsed.success) return { ok: false, message: "Something on this page was out of date or incomplete. Refresh the page and try again." };
  const admin = await requireAdmin();
  if (!("userId" in admin)) return admin;

  const result = SCHEMAS[parsed.data.key].safeParse(parsed.data.value);
  if (!result.success) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of result.error.issues) fieldErrors[issue.path.join(".") || "_"] ??= issue.message;
    return { ok: false, message: "Some fields need fixing.", fieldErrors };
  }
  return save(parsed.data.key, result.data, admin.userId);
}

const LOGO_MAX_BYTES = 512 * 1024;

/** Uploads the logo (PNG or JPEG, up to 512 KB) to private storage and points the profile at it. */
export async function uploadLogo(formData: FormData): Promise<SettingsResult> {
  const admin = await requireAdmin();
  if (!("userId" in admin)) return admin;
  const file = formData.get("logo");
  if (!(file instanceof File) || file.size === 0) return { ok: false, message: "Choose a PNG or JPEG file." };
  if (file.size > LOGO_MAX_BYTES) return { ok: false, message: "The logo must be 512 KB or smaller." };

  const bytes = new Uint8Array(await file.arrayBuffer());
  const isPng = bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  const isJpeg = bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (!isPng && !isJpeg) return { ok: false, message: "That file isn’t a PNG or JPEG image (SVG isn’t supported in the PDF yet). Save the logo as PNG or JPEG and upload it again." };

  const path = `logo/${crypto.randomUUID()}.${isPng ? "png" : "jpg"}`;
  const { error: upErr } = await createServiceClient()
    .storage.from("branding")
    .upload(path, bytes, { contentType: isPng ? "image/png" : "image/jpeg", upsert: false });
  if (upErr) {
    const reported = await reportError(upErr, { area: "settings.logo_upload", userId: admin.userId, path: "/admin/settings" });
    return { ok: false, message: reported.message, reference: reported.reference };
  }
  return save("business_profile", { logo_path: path }, admin.userId);
}

export async function removeLogo(): Promise<SettingsResult> {
  const admin = await requireAdmin();
  if (!("userId" in admin)) return admin;
  return save("business_profile", { logo_path: null }, admin.userId);
}

/** Test mode on/off and its allow-list (the database checks the addresses again and logs the change). */
export async function saveTestMode(input: unknown): Promise<SettingsResult> {
  const parsed = z
    .object({
      enabled: z.boolean(),
      allowlist: z.array(z.string().trim().toLowerCase()).max(20, "At most 20 addresses."),
    })
    .safeParse(input);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Something on this page was out of date or incomplete. Refresh the page and try again." };
  const list = parsed.data.allowlist.filter(Boolean);
  const bad = list.find((a) => !z.email().safeParse(a).success);
  if (bad) return { ok: false, message: `“${bad}” is not a valid email address.` };
  if (parsed.data.enabled && list.length === 0) {
    return { ok: false, message: "With test mode on, add at least one address, or nothing can be sent." };
  }
  const admin = await requireAdmin();
  if (!("userId" in admin)) return admin;

  const supabase = await createUserClient();
  const { error } = await supabase.rpc("admin_set_test_mode", { p_enabled: parsed.data.enabled, p_allowlist: list });
  if (error) {
    if (error.code === "22023") return { ok: false, message: error.message };
    if (error.code === "42501") return { ok: false, message: "Only an admin can change test mode." };
    const reported = await reportError(error, { area: "settings.test_mode", userId: admin.userId, path: "/admin/settings" });
    return { ok: false, message: reported.message, reference: reported.reference };
  }
  revalidatePath("/admin/settings");
  return {
    ok: true,
    message: parsed.data.enabled
      ? "Saved. Email can only go to the addresses listed, with “[TEST]” in the subject."
      : "Saved. Test mode is OFF: approved proposals (not marked Test) can now be sent to real clients.",
  };
}
