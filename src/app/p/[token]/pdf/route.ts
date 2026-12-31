import { createHash } from "node:crypto";
import { connection } from "next/server";
import { reportError } from "@/lib/errors";
import { openLink } from "@/lib/links/open";
import { createServiceClient } from "@/lib/supabase/admin";
import { VERSION_BUCKET } from "@/lib/versions/submission";

const HEADERS = { "cache-control": "private, no-store", "x-robots-tag": "noindex, nofollow", "referrer-policy": "no-referrer" };

function text(status: number, message: string) {
  return new Response(message, { status, headers: { ...HEADERS, "content-type": "text/plain; charset=utf-8" } });
}

/** The frozen approved PDF behind a working private link. The stored file's hash is checked first. */
export async function GET(req: Request, ctx: RouteContext<"/p/[token]/pdf">) {
  await connection();
  const { token } = await ctx.params;
  const v = await openLink(token, "pdf", req.headers.get("user-agent"));
  if (v.status !== "ok") {
    // Same wording as the page; the page explains each case.
    return Response.redirect(new URL(`/p/${encodeURIComponent(token)}`, req.url), 303);
  }
  try {
    const { data: file, error } = await createServiceClient().storage.from(VERSION_BUCKET).download(v.pdf_path!);
    if (error) throw error;
    const bytes = Buffer.from(await file.arrayBuffer());
    const hash = createHash("sha256").update(bytes).digest("hex");
    if (hash !== v.pdf_sha256) {
      const rep = await reportError(new Error("Stored PDF does not match the version hash"), {
        area: "link.pdf.integrity",
        details: { versionId: v.version_id, expected: v.pdf_sha256, actual: hash },
      });
      return text(500, `This file could not be shown. Please contact us. (Reference ${rep.reference})`);
    }
    return new Response(new Uint8Array(bytes), {
      headers: {
        ...HEADERS,
        "content-type": "application/pdf",
        "content-disposition": `inline; filename="${v.reference}-v${v.number}.pdf"`,
      },
    });
  } catch (err) {
    const rep = await reportError(err, { area: "link.pdf", details: { versionId: v.version_id } });
    return text(500, `This file could not be loaded. Please try again. (Reference ${rep.reference})`);
  }
}
