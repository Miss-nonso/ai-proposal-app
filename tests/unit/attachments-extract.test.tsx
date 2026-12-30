import { Document, Page, Text, renderToBuffer } from "@react-pdf/renderer";
import { readFileSync } from "node:fs";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { detectType, extractAttachment } from "@/lib/attachments/extract";
import { describeRejectedType, findSensitiveTerms, MAX_PDF_PAGES, mimeForFileName } from "@/lib/attachments/rules";
import { registerPdfFonts } from "@/pdf/fonts";

const enc = (s: string) => new TextEncoder().encode(s);

async function pdfWith(pages: string[]): Promise<Uint8Array> {
  registerPdfFonts();
  const buf = await renderToBuffer(
    <Document>
      {pages.map((t, i) => (
        <Page key={i} size="A4" style={{ fontFamily: "NotoSans", padding: 40 }}>
          {t ? <Text>{t}</Text> : null}
        </Page>
      ))}
    </Document>,
  );
  return new Uint8Array(buf);
}

async function docxWith(text: string): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
  );
  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`,
  );
  return new Uint8Array(await zip.generateAsync({ type: "uint8array" }));
}

const LONG = "The client, an invented bakery chain, needs a new ordering website with delivery tracking. ".repeat(3);

describe("file type rules", () => {
  it("accepts only the listed extensions and explains rejections", () => {
    expect(mimeForFileName("Brief.PDF")).toBe("application/pdf");
    expect(mimeForFileName("notes.md")).toBe("text/markdown");
    expect(mimeForFileName("scan.png")).toBeNull();
    expect(describeRejectedType("old.doc")).toMatch(/\.docx/);
    expect(describeRejectedType("sheet.xlsx")).toMatch(/CSV/);
  });

  it("flags internal cost wording", () => {
    expect(findSensitiveTerms("Our margin is 40% and the markup on hosting is 2x")).toEqual(["margin", "markup"]);
    expect(findSensitiveTerms("A plain project brief")).toEqual([]);
  });

  it("detects types from bytes, not names", () => {
    expect(detectType(enc("%PDF-1.7 ..."))).toBe("pdf");
    expect(detectType(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2]))).toBe("docx");
    expect(detectType(enc("hello"))).toBe("text");
    expect(detectType(new Uint8Array([0x4d, 0x5a, 0, 0, 1]))).toBe("unknown");
  });
});

describe("extractAttachment", () => {
  it("reads a real multi-page PDF", async () => {
    const r = await extractAttachment("brief.pdf", await pdfWith([LONG, "Second page about delivery tracking and margins."]));
    expect(r.status).toBe("read");
    expect(r.pageCount).toBe(2);
    expect(r.text).toContain("invented bakery chain");
    expect(r.sensitiveTerms).toContain("margin");
    expect(r.sha256).toMatch(/^[0-9a-f]{64}$/);
  }, 30_000);

  it("marks a PDF with no text layer as visual only (never pretends to read it)", async () => {
    const r = await extractAttachment("scan.pdf", await pdfWith(["", ""]));
    expect(r.status).toBe("visual_only");
    expect(r.reason).toMatch(/scan/);
  }, 30_000);

  it("refuses a renamed file pretending to be a PDF", async () => {
    const r = await extractAttachment("invoice.pdf", new Uint8Array([0x4d, 0x5a, 0x90, 0, 3, 0, 0, 0]));
    expect(r.status).toBe("not_read");
    expect(r.reason).toMatch(/not a valid PDF/);
    expect(r.text).toBeNull();
  });

  it("reports a damaged PDF as not read", async () => {
    const r = await extractAttachment("broken.pdf", enc("%PDF-1.7\nthis is not really a pdf"));
    expect(r.status).toBe("not_read");
  });

  it("reports a password-protected PDF as not read, with the reason", async () => {
    const bytes = new Uint8Array(readFileSync(new URL("../fixtures/password-protected.pdf", import.meta.url)));
    const r = await extractAttachment("locked.pdf", bytes);
    expect(r.status).toBe("not_read");
    expect(r.reason).toMatch(/password-protected/);
    expect(r.text).toBeNull();
  }, 30_000);

  it("refuses a PDF over the page limit instead of reading part of it", async () => {
    const r = await extractAttachment("long.pdf", await pdfWith(Array.from({ length: MAX_PDF_PAGES + 1 }, (_, i) => `Page ${i + 1}`)));
    expect(r.status).toBe("not_read");
    expect(r.reason).toMatch(new RegExp(`${MAX_PDF_PAGES + 1} pages; the limit is ${MAX_PDF_PAGES}`));
    expect(r.text).toBeNull();
  }, 60_000);

  it("reads a Word document", async () => {
    const r = await extractAttachment("brief.docx", await docxWith("Scope: invented ordering website for a bakery."));
    expect(r.status).toBe("read");
    expect(r.text).toContain("ordering website");
  });

  it("refuses a zip that is not a Word document", async () => {
    const zip = new JSZip();
    zip.file("readme.txt", "not word");
    const r = await extractAttachment("fake.docx", new Uint8Array(await zip.generateAsync({ type: "uint8array" })));
    expect(r.status).toBe("not_read");
  });

  it("reads UTF-8 text and refuses binary renamed as text", async () => {
    const ok = await extractAttachment("notes.txt", enc("Client: Adébáyò Foods (invented)\r\nNeeds: catalogue"));
    expect(ok.status).toBe("read");
    expect(ok.text).toBe("Client: Adébáyò Foods (invented)\nNeeds: catalogue");
    const bad = await extractAttachment("data.csv", new Uint8Array([0x61, 0, 0x62]));
    expect(bad.status).toBe("not_read");
  });

  it("refuses empty files", async () => {
    expect((await extractAttachment("empty.txt", new Uint8Array())).status).toBe("not_read");
    expect((await extractAttachment("blank.md", enc("   \n\n "))).status).toBe("not_read");
  });

  it("keeps only the first 200,000 characters and says so", async () => {
    const r = await extractAttachment("huge.txt", enc("a".repeat(250_000)));
    expect(r.status).toBe("partial");
    expect(r.text).toHaveLength(200_000);
    expect(r.reason).toMatch(/first 200,000/);
  });
});
