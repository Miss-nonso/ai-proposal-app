import { renderToBuffer } from "@react-pdf/renderer";
import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FontCheckDocument } from "@/pdf/font-check-document";
import { registerPdfFonts } from "@/pdf/fonts";

describe("PDF font check", () => {
  it("renders a multi-page PDF with the embedded Noto Sans font", async () => {
    registerPdfFonts();
    const buf = await renderToBuffer(<FontCheckDocument generatedAt="29 Dec 2026, 20:00" />);
    expect(buf.subarray(0, 5).toString()).toBe("%PDF-");
    const raw = buf.toString("latin1");
    expect(raw).toMatch(/NotoSans/);
    expect((raw.match(/\/Type\s*\/Page[^s]/g) ?? []).length).toBeGreaterThan(1);
    if (process.env.PDF_OUT) writeFileSync(process.env.PDF_OUT, buf);
  }, 30_000);
});
