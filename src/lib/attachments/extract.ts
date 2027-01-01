import "server-only";
import { createHash } from "node:crypto";
import {
  ACCEPTED_LABEL,
  MAX_EXTRACTED_CHARS,
  MAX_FILE_BYTES,
  MAX_PDF_PAGES,
  fileExtension,
  findSensitiveTerms,
} from "./rules";

export type ExtractionResult = {
  status: "read" | "partial" | "visual_only" | "not_read";
  reason: string | null;
  mimeType: string | null;
  pageCount: number | null;
  text: string | null;
  sha256: string;
  sensitiveTerms: string[];
};

type Detected = "pdf" | "docx" | "text" | "unknown";

/** Identify the real file type from its bytes (never trust the name alone). */
export function detectType(bytes: Uint8Array): Detected {
  if (bytes.length >= 5 && Buffer.from(bytes.subarray(0, 5)).toString("latin1") === "%PDF-") return "pdf";
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) return "docx";
  // Text: valid UTF-8 without NUL bytes.
  if (!bytes.includes(0)) {
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      return "text";
    } catch {
      return "unknown";
    }
  }
  return "unknown";
}

function normalise(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function finish(
  base: Omit<ExtractionResult, "sensitiveTerms" | "status" | "reason"> & { status?: ExtractionResult["status"]; reason?: string | null },
): ExtractionResult {
  let text = base.text;
  let status = base.status ?? "read";
  let reason = base.reason ?? null;
  if (text !== null && text.length > MAX_EXTRACTED_CHARS) {
    text = text.slice(0, MAX_EXTRACTED_CHARS);
    status = "partial";
    reason = `only the first ${MAX_EXTRACTED_CHARS.toLocaleString("en-US")} characters were read (the file is very long). If something important comes later, upload just that part or copy it into “Paste text”`;
  }
  return { ...base, text, status, reason, sensitiveTerms: text ? findSensitiveTerms(text) : [] };
}

/**
 * Checks a file and extracts its text. Never throws for bad files: every
 * problem becomes status "not_read" with a plain reason.
 */
export async function extractAttachment(fileName: string, bytes: Uint8Array): Promise<ExtractionResult> {
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const notRead = (reason: string, mimeType: string | null = null): ExtractionResult => ({
    status: "not_read",
    reason,
    mimeType,
    pageCount: null,
    text: null,
    sha256,
    sensitiveTerms: [],
  });

  if (bytes.length === 0) return notRead("the file is empty. Check you picked the right file, then upload it again");
  if (bytes.length > MAX_FILE_BYTES) return notRead("the file is larger than 10 MB. Upload a smaller copy, or only the pages that matter");

  const ext = fileExtension(fileName);
  const detected = detectType(bytes);

  if (ext === "pdf") {
    if (detected !== "pdf") return notRead("the file is named .pdf but is not a valid PDF. Open it on your computer, save it again as a PDF, and upload that copy");
    return extractPdf(bytes, sha256);
  }
  if (ext === "docx") {
    if (detected !== "docx") return notRead("the file is named .docx but is not a valid Word document. Open it on your computer, save it again as Word (.docx) or PDF, and upload that copy");
    return extractDocx(bytes, sha256);
  }
  if (["txt", "md", "csv"].includes(ext)) {
    if (detected !== "text") return notRead("the text in this file couldn’t be read (it may be saved in an old text format, or be another kind of file renamed). Save it as a PDF or Word file and upload that, or copy the text into “Paste text”");
    const text = normalise(new TextDecoder("utf-8").decode(bytes));
    if (text.length === 0) return notRead("the file contains no text. Check you picked the right file");
    const mime = ext === "csv" ? "text/csv" : ext === "md" ? "text/markdown" : "text/plain";
    return finish({ mimeType: mime, pageCount: null, text, sha256 });
  }
  return notRead(`this file type isn’t accepted (accepted: ${ACCEPTED_LABEL})`);
}

async function extractPdf(bytes: Uint8Array, sha256: string): Promise<ExtractionResult> {
  const mimeType = "application/pdf";
  const { getDocumentProxy, extractText } = await import("unpdf");
  let pdf;
  try {
    // Copy: pdf.js may transfer (detach) the buffer it is given.
    pdf = await getDocumentProxy(new Uint8Array(bytes));
  } catch (err) {
    const name = (err as { name?: string })?.name ?? "";
    const message = (err as Error)?.message ?? "";
    if (name === "PasswordException" || /password/i.test(message)) {
      return { status: "not_read", reason: "the PDF is password-protected. Save a copy without the password and upload that, or copy the text into “Paste text”", mimeType, pageCount: null, text: null, sha256, sensitiveTerms: [] };
    }
    return { status: "not_read", reason: "the PDF is damaged or could not be opened. Check it opens on your computer, save a fresh copy, and upload again", mimeType, pageCount: null, text: null, sha256, sensitiveTerms: [] };
  }

  try {
    const pageCount = pdf.numPages;
    if (pageCount > MAX_PDF_PAGES) {
      return {
        status: "not_read",
        reason: `the PDF has ${pageCount} pages; the limit is ${MAX_PDF_PAGES}. Upload only the pages that matter (save just those pages as a new PDF)`,
        mimeType,
        pageCount,
        text: null,
        sha256,
        sensitiveTerms: [],
      };
    }
    const { text } = await extractText(pdf, { mergePages: true });
    const clean = normalise(text);
    // A scanned PDF has pages but (almost) no text layer.
    if (clean.replace(/\s/g, "").length < Math.max(20, pageCount * 15)) {
      return {
        status: "visual_only",
        reason: "no readable text found (probably a scan or a photo). The app can’t read scanned pages: copy the key points into “Paste text”, or upload a typed copy",
        mimeType,
        pageCount,
        text: clean || null,
        sha256,
        sensitiveTerms: [],
      };
    }
    return finish({ mimeType, pageCount, text: clean, sha256 });
  } catch {
    return { status: "not_read", reason: "the PDF text could not be read. Save it again as a PDF, or copy the important text into “Paste text”", mimeType, pageCount: null, text: null, sha256, sensitiveTerms: [] };
  } finally {
    await pdf.loadingTask.destroy().catch(() => undefined);
  }
}

async function extractDocx(bytes: Uint8Array, sha256: string): Promise<ExtractionResult> {
  const mimeType = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  try {
    const mammoth = await import("mammoth");
    const { value } = await mammoth.extractRawText({ buffer: Buffer.from(bytes) });
    const text = normalise(value);
    if (text.length === 0) {
      return { status: "not_read", reason: "the document contains no text. Check you picked the right file", mimeType, pageCount: null, text: null, sha256, sensitiveTerms: [] };
    }
    return finish({ mimeType, pageCount: null, text, sha256 });
  } catch (err) {
    const message = (err as Error)?.message ?? "";
    const reason = /encrypt|password/i.test(message)
      ? "the document is password-protected. Save a copy without the password and upload that"
      : "the Word document is damaged or not a real .docx file. Open it on your computer, save it again, and upload that copy";
    return { status: "not_read", reason, mimeType, pageCount: null, text: null, sha256, sensitiveTerms: [] };
  }
}
