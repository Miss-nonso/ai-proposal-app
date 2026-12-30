"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { hasRole, lookupCurrentUser } from "@/lib/auth";
import { reportError } from "@/lib/errors";
import { FAILURE_SWITCH_MAX_MINUTES, FAILURE_TARGETS } from "@/lib/failure-switch";

export type ActionResult = { ok?: boolean; error?: string; reference?: string };

const accessSchema = z.object({
  userId: z.uuid(),
  roles: z.array(z.enum(["salesperson", "manager", "admin"])).min(1, "Choose at least one role."),
  isActive: z.boolean(),
});

export async function setUserAccess(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const current = await lookupCurrentUser();
  if (current.status !== "ok" || !hasRole(current.user, "admin")) {
    return { error: "Only an admin can change user access." };
  }

  const parsed = accessSchema.safeParse({
    userId: formData.get("userId"),
    roles: formData.getAll("roles"),
    isActive: formData.get("isActive") === "on",
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Invalid input." };
  }

  // Reuse the client whose session was just confirmed.
  const { supabase } = current;
  // The database function checks the admin role again and logs the change
  // in the same transaction.
  const { error } = await supabase.rpc("admin_set_user_access", {
    p_user_id: parsed.data.userId,
    p_roles: parsed.data.roles,
    p_is_active: parsed.data.isActive,
  });

  if (error) {
    // Messages raised by our own checks are safe to show.
    if (error.code === "42501" || error.code === "P0001") {
      return { error: error.message };
    }
    const reported = await reportError(error, {
      area: "admin.set_user_access",
      userId: current.user.id,
      path: "/admin",
    });
    return { error: reported.message, reference: reported.reference };
  }

  revalidatePath("/admin");
  return { ok: true };
}

const switchSchema = z.object({
  targets: z.array(z.enum(FAILURE_TARGETS)),
  minutes: z.coerce.number().int().min(1).max(FAILURE_SWITCH_MAX_MINUTES),
});

/** Turns the failure switch on for the chosen targets (1–15 minutes), or off with no targets. */
export async function setFailureSwitch(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const current = await lookupCurrentUser();
  if (current.status !== "ok" || !hasRole(current.user, "admin")) {
    return { error: "Only an admin can use the failure switch." };
  }
  const turnOff = formData.get("intent") === "off";
  const parsed = switchSchema.safeParse({
    targets: turnOff ? [] : formData.getAll("targets"),
    minutes: formData.get("minutes") ?? FAILURE_SWITCH_MAX_MINUTES,
  });
  if (!parsed.success) return { error: "Choose valid targets and 1 to 15 minutes." };
  if (!turnOff && parsed.data.targets.length === 0) return { error: "Tick at least one thing to fail, or use Turn off." };

  // The database checks the admin role again and logs the change before applying it.
  const { error } = await current.supabase.rpc("admin_set_failure_switch", {
    p_targets: parsed.data.targets,
    p_minutes: parsed.data.minutes,
  });
  if (error) {
    if (error.code === "42501") return { error: error.message };
    const reported = await reportError(error, { area: "admin.failure_switch", userId: current.user.id, path: "/admin" });
    return { error: reported.message, reference: reported.reference };
  }
  revalidatePath("/", "layout");
  return { ok: true };
}
