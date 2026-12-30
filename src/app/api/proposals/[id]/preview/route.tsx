import { renderToBuffer } from "@react-pdf/renderer";
import { NextResponse } from "next/server";
import { lookupCurrentUser } from "@/lib/auth";
import { isSimulatedFailure, reportError } from "@/lib/errors";
import { loadPreviewData } from "@/lib/pdf/proposal-data";
import { allowRequest, RATE_LIMITS } from "@/lib/rate-limit";
import { registerPdfFonts } from "@/pdf/fonts";
import { ProposalDocument } from "@/pdf/proposal-document";

/**
 * Live draft preview: the working proposal as the client would see it,
 * watermarked "DRAFT — not approved". Nothing is stored. Anyone who can see
 * the proposal (owner, manager, admin) can preview it; others get 404.
 */
export async function GET(_req: Request, ctx: RouteContext<"/api/proposals/[id]/preview">) {
  const { id } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });

  let userId: string | undefined;
  try {
    const current = await lookupCurrentUser();
    if (current.status !== "ok") return NextResponse.json({ error: "Not signed in" }, { status: 401 });
    userId = current.user.id;
    if (!(await allowRequest(`pdf-preview:${userId}`, RATE_LIMITS.pdfPreviewPerUser))) {
      return NextResponse.json({ error: "Too many previews in a short time. Wait a few minutes." }, { status: 429 });
    }

    const data = await loadPreviewData(current.supabase, id);
    if (!data) return NextResponse.json({ error: "Not found" }, { status: 404 });

    // The admin failure switch can force PDF creation to fail (testing).
    const { data: forced, error: fErr } = await current.supabase.rpc("failure_active", { p_target: "pdf" });
    if (fErr) throw fErr;
    if (forced === true) throw new Error("Simulated failure: PDF creation (failure switch is on)");

    registerPdfFonts();
    const pdf = await renderToBuffer(<ProposalDocument d={data} />);
    return new NextResponse(new Uint8Array(pdf), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${data.reference}-DRAFT.pdf"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (err) {
    const reported = await reportError(err, { area: "pdf.preview", userId, path: `/api/proposals/${id}/preview` });
    // Plain text: this response is shown inside the preview frame.
    const text = isSimulatedFailure(err) ? reported.message : `The preview could not be created. ${reported.message}`;
    return new NextResponse(`${text}\n\nReference: ${reported.reference}\nUse Refresh to try again.`, {
      status: 500,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
    });
  }
}
