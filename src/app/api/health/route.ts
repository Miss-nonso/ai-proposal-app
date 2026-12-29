import { NextResponse } from "next/server";
import { connection } from "next/server";
import { createServiceClient } from "@/lib/supabase/admin";

/**
 * Public health check (no data returned). Also used as the daily keep-alive
 * so the free Supabase project is not paused for inactivity.
 */
export async function GET() {
  await connection();
  const started = Date.now();
  try {
    const supabase = createServiceClient();
    const { error } = await supabase.from("app_settings").select("key").limit(1);
    if (error) throw error;
    return NextResponse.json(
      { status: "ok", database: "ok", ms: Date.now() - started },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return NextResponse.json(
      { status: "degraded", database: "unreachable" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
