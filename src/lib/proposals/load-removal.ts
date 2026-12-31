import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createServiceClient } from "@/lib/supabase/admin";
import type { RemovalRequest } from "./removal";

/** The waiting removal request of a proposal the user can see, or null. */
export async function loadRemovalRequest(supabase: SupabaseClient, proposalId: string): Promise<RemovalRequest | null> {
  const { data, error } = await supabase
    .from("proposals")
    .select("removal_requested_at, removal_requested_by, removal_request_reason")
    .eq("id", proposalId)
    .maybeSingle();
  if (error) throw error;
  if (!data?.removal_requested_at || !data.removal_requested_by) return null;
  // Salespeople can't read other profiles; the requester's name comes from the server.
  const { data: who } = await createServiceClient().from("profiles").select("full_name").eq("id", data.removal_requested_by).maybeSingle();
  return {
    requestedAt: data.removal_requested_at,
    requestedById: data.removal_requested_by,
    requestedByName: who?.full_name || "Someone",
    reason: data.removal_request_reason ?? "",
  };
}
