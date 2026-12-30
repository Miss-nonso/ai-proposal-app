import "server-only";
import { timingSafeEqual } from "node:crypto";
import { serverEnv } from "@/lib/env";

/**
 * Scheduled calls (pg_cron via pg_net, and Vercel Cron) send
 * `Authorization: Bearer <CRON_SECRET>`. Anything else is refused.
 * Returns null when allowed, or the HTTP status to answer with.
 */
export function cronAuthFailure(request: Request): 401 | 503 | null {
  const secret = serverEnv().CRON_SECRET;
  if (!secret || secret.length < 32) return 503;
  const got = request.headers.get("authorization") ?? "";
  const expected = Buffer.from(`Bearer ${secret}`);
  const actual = Buffer.from(got);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return 401;
  return null;
}
