import { connection } from "next/server";
import { hasRole, lookupCurrentUser } from "@/lib/auth";
import { reportError } from "@/lib/errors";
import { fileStamp, toCsv } from "@/lib/export/csv";
import { REGISTER_HEADER, registerCsvRows } from "@/lib/export/rows";
import { todayInTimeZone } from "@/lib/intake/dates";
import { applyFilters, hasActiveFilters, parseFilters } from "@/lib/register/filter";
import { loadRegister } from "@/lib/register/load";

function text(status: number, message: string) {
  return new Response(message, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
}

/**
 * The register as CSV, with the same filters as the page (query string).
 * Managers and admins only. The export is logged before the file is served;
 * if logging fails, nothing is served.
 */
export async function GET(req: Request) {
  await connection(); // always per request: it depends on who is signed in
  let userId: string | undefined;
  try {
    const lookup = await lookupCurrentUser();
    if (lookup.status !== "ok") return text(401, "Sign in to export.");
    userId = lookup.user.id;
    if (!hasRole(lookup.user, "manager")) return text(403, "Only a manager or admin can export the register.");
    const supabase = lookup.supabase;

    const [{ rows, capped }, tzRes] = await Promise.all([
      loadRegister(supabase),
      supabase.from("app_settings").select("value").eq("key", "business_timezone").maybeSingle(),
    ]);
    if (tzRes.error) throw tzRes.error;
    const timeZone = typeof tzRes.data?.value === "string" ? tzRes.data.value : "Africa/Lagos";
    const today = todayInTimeZone(timeZone);

    const sp = Object.fromEntries(new URL(req.url).searchParams.entries());
    const { filters, problems } = parseFilters(sp);
    if (problems.length) return text(400, `Fix the filters first: ${problems.join(" ")}`);
    const shown = applyFilters(rows, filters, today);

    const { error: logErr } = await supabase.rpc("log_export", {
      p_kind: "register",
      p_rows: shown.length,
      p_filters: hasActiveFilters(filters) ? { ...sp, capped } : { capped },
    });
    if (logErr) {
      if (logErr.code === "42501") return text(403, "Only a manager or admin can export the register.");
      throw logErr;
    }

    const csv = toCsv(REGISTER_HEADER, registerCsvRows(shown, timeZone, today));
    return new Response(csv, {
      status: 200,
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="proposal-register-${fileStamp(timeZone)}.csv"`,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (err) {
    const r = await reportError(err, { area: "export.register", userId, path: "/api/export/register" });
    return text(500, `${r.message} Nothing was exported. Reference: ${r.reference}`);
  }
}
