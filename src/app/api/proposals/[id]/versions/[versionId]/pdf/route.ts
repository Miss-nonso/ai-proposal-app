import { createHash } from "node:crypto";
import { lookupCurrentUser } from "@/lib/auth";
import { reportError } from "@/lib/errors";
import { createServiceClient } from "@/lib/supabase/admin";
import { VERSION_BUCKET } from "@/lib/versions/submission";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function text(status: number, message: string) {
  return new Response(message, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
}

/**
 * The frozen PDF of a submitted version.
 *   ?final=1 → download as the final proposal: approved versions only; logged.
 *   otherwise → view for review (owner and managers), shown inline.
 * The stored file's hash is checked against the version before it is served.
 */
export async function GET(req: Request, ctx: RouteContext<"/api/proposals/[id]/versions/[versionId]/pdf">) {
  const { id, versionId } = await ctx.params;
  if (!UUID.test(id) || !UUID.test(versionId)) return text(404, "Not found.");
  const final = new URL(req.url).searchParams.get("final") === "1";

  let userId: string | undefined;
  try {
    const lookup = await lookupCurrentUser();
    if (lookup.status !== "ok") return text(401, "Sign in to view this file.");
    userId = lookup.user.id;

    const { data, error } = await lookup.supabase.rpc("record_version_download", { p_version_id: versionId, p_final: final });
    if (error) throw error;
    const row = (data as { allowed: boolean; reason: string; reference: string | null; number: number | null; pdf_path: string | null; pdf_sha256: string | null }[])[0];
    if (!row || row.reason === "not_found") return text(404, "Not found.");
    if (!row.allowed) {
      return text(403, "Only an approved version can be downloaded as the final proposal. This attempt was logged.");
    }

    const { data: file, error: dErr } = await createServiceClient().storage.from(VERSION_BUCKET).download(row.pdf_path!);
    if (dErr) throw dErr;
    const bytes = Buffer.from(await file.arrayBuffer());
    const hash = createHash("sha256").update(bytes).digest("hex");
    if (hash !== row.pdf_sha256) {
      const rep = await reportError(new Error("Stored PDF does not match the version hash"), {
        area: "version.pdf.integrity",
        userId,
        details: { versionId, expected: row.pdf_sha256, actual: hash },
      });
      return text(500, `The stored file does not match the approved version, so it was not served. Reference ${rep.reference}.`);
    }

    const name = `${row.reference}-v${row.number}${final ? "" : "-for-review"}.pdf`;
    return new Response(new Uint8Array(bytes), {
      headers: {
        "content-type": "application/pdf",
        "content-disposition": `${final ? "attachment" : "inline"}; filename="${name}"`,
        "cache-control": "private, no-store",
        "x-content-sha256": hash,
      },
    });
  } catch (err) {
    const rep = await reportError(err, { area: "version.pdf", userId, details: { versionId, final } });
    return text(500, `The file could not be loaded. Reference ${rep.reference}. Try again.`);
  }
}
