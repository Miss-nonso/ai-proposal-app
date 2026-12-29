/** Upload rules shared by the browser (early feedback) and the server (enforced). */

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_ATTACHMENTS = 5;
export const MAX_PDF_PAGES = 50;
export const MAX_EXTRACTED_CHARS = 200_000;
export const MAX_PASTED_CHARS = 50_000;

export const ACCEPTED_TYPES = [
  { ext: "pdf", mime: "application/pdf", label: "PDF" },
  { ext: "docx", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", label: "Word (.docx)" },
  { ext: "txt", mime: "text/plain", label: "Text (.txt)" },
  { ext: "md", mime: "text/markdown", label: "Markdown (.md)" },
  { ext: "csv", mime: "text/csv", label: "CSV" },
] as const;

export const ACCEPTED_LABEL = ACCEPTED_TYPES.map((t) => t.label).join(", ");
export const ACCEPT_ATTRIBUTE = ACCEPTED_TYPES.map((t) => `.${t.ext}`).join(",");

export function fileExtension(name: string): string {
  const m = /\.([a-z0-9]+)$/i.exec(name.trim());
  return m ? m[1].toLowerCase() : "";
}

/** Returns the canonical MIME type for an accepted file name, or null. */
export function mimeForFileName(name: string): string | null {
  const ext = fileExtension(name);
  return ACCEPTED_TYPES.find((t) => t.ext === ext)?.mime ?? null;
}

export function describeRejectedType(name: string): string {
  const ext = fileExtension(name);
  if (ext === "doc") return "Old Word .doc files can’t be read. Save it as .docx or PDF and upload again.";
  if (["xls", "xlsx"].includes(ext)) return "Spreadsheets can’t be read directly. Export the sheet as CSV or PDF.";
  if (["png", "jpg", "jpeg", "gif", "webp", "heic"].includes(ext)) return "Images aren’t accepted. Put the image in a PDF if it matters.";
  return `This file type isn’t accepted. Accepted types: ${ACCEPTED_LABEL}.`;
}

/** Words suggesting internal cost or margin information. */
export const SENSITIVE_PATTERNS: { term: string; pattern: RegExp }[] = [
  { term: "margin", pattern: /\bmargins?\b/i },
  { term: "markup", pattern: /\bmark-?ups?\b/i },
  { term: "cost rate", pattern: /\bcost rates?\b/i },
  { term: "our cost", pattern: /\bour costs?\b/i },
  { term: "internal cost", pattern: /\binternal costs?\b/i },
  { term: "profit", pattern: /\bprofit\b/i },
  { term: "day rate", pattern: /\b(internal|contractor) day rates?\b/i },
  { term: "salary", pattern: /\bsalar(y|ies)\b/i },
  { term: "confidential", pattern: /\b(strictly )?confidential\b/i },
];

export function findSensitiveTerms(text: string): string[] {
  return SENSITIVE_PATTERNS.filter((p) => p.pattern.test(text)).map((p) => p.term);
}
