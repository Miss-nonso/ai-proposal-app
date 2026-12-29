"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { hasRole, lookupCurrentUser } from "@/lib/auth";
import { reportError } from "@/lib/errors";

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
