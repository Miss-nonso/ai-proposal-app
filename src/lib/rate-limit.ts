import "server-only";
import { createServiceClient } from "@/lib/supabase/admin";

export type RateLimitRule = { limit: number; windowSeconds: number };

export const RATE_LIMITS = {
  loginPerIp: { limit: 20, windowSeconds: 15 * 60 },
  loginPerEmail: { limit: 8, windowSeconds: 15 * 60 },
  pdfPreviewPerUser: { limit: 60, windowSeconds: 10 * 60 },
  resetRequestPerIp: { limit: 10, windowSeconds: 60 * 60 },
  resetRequestPerEmail: { limit: 3, windowSeconds: 60 * 60 },
  resetSubmitPerIp: { limit: 20, windowSeconds: 15 * 60 },
  passwordChangePerUser: { limit: 8, windowSeconds: 15 * 60 },
} satisfies Record<string, RateLimitRule>;

/**
 * Returns true when the action is allowed. Fails closed: if the limiter
 * cannot be reached, the action is refused (the caller shows a clear message).
 */
export async function allowRequest(bucket: string, rule: RateLimitRule): Promise<boolean> {
  const supabase = createServiceClient();
  const { data, error } = await supabase.rpc("check_rate_limit", {
    p_bucket: bucket.slice(0, 200),
    p_limit: rule.limit,
    p_window_seconds: rule.windowSeconds,
  });
  if (error) throw error;
  return data === true;
}
