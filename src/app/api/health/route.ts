import { NextResponse } from "next/server";
import { connection } from "next/server";
import { serverEnv } from "@/lib/env";
import { createServiceClient } from "@/lib/supabase/admin";

/**
 * Public health check (no data returned). Also used as the daily keep-alive
 * so the free Supabase project is not paused for inactivity.
 */
export async function GET() {
  await connection();
  const started = Date.now();
  let ai: "configured" | "missing" = "missing";
  try {
    ai = serverEnv().ANTHROPIC_API_KEY ? "configured" : "missing";
    if (ai === "missing") console.error("[health] ANTHROPIC_API_KEY is not set: AI drafting is unavailable");
  } catch (err) {
    // Setting names only (never values) go to the server log; the public
    // response says just that the configuration is incomplete.
    console.error(`[health] ${(err as Error).message}`);
    return NextResponse.json(
      { status: "degraded", configuration: "incomplete" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
  try {
    const supabase = createServiceClient();
    const { error } = await supabase.from("app_settings").select("key").limit(1);
    if (error) throw error;
    return NextResponse.json(
      { status: "ok", database: "ok", ai, ms: Date.now() - started },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    console.error(`[health] database check failed: ${(err as { message?: string })?.message ?? "unknown error"}`);
    return NextResponse.json(
      { status: "degraded", database: "unreachable" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
