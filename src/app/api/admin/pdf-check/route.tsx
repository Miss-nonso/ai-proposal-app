import { renderToBuffer } from "@react-pdf/renderer";
import { NextResponse } from "next/server";
import { hasRole, lookupCurrentUser } from "@/lib/auth";
import { reportError } from "@/lib/errors";
import { FontCheckDocument } from "@/pdf/font-check-document";
import { registerPdfFonts } from "@/pdf/fonts";

export async function GET() {
  const current = await lookupCurrentUser();
  if (current.status !== "ok") {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }
  if (!hasRole(current.user, "admin")) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const generatedAt = new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Africa/Lagos",
  }).format(new Date());
  const document = <FontCheckDocument generatedAt={generatedAt} />;

  try {
    registerPdfFonts();
    const pdf = await renderToBuffer(document);
    return new NextResponse(new Uint8Array(pdf), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": 'attachment; filename="pdf-font-check.pdf"',
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    const reported = await reportError(err, {
      area: "pdf.font_check",
      userId: current.user.id,
      path: "/api/admin/pdf-check",
    });
    return NextResponse.json(
      { error: "The PDF could not be created.", reference: reported.reference },
      { status: 500 },
    );
  }
}
