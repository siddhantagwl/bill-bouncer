/**
 * Checks for PDFs that visitors drop in. Pure; used by POST /api/bills and by the drop zone.
 * OWNER: UI module.
 */

/** Visitor PDFs are capped at 500 KB (the intake layer itself accepts up to 1 MB). */
export const MAX_UPLOAD_PDF_BYTES = 500 * 1024;

const PDF_MAGIC_BYTES = [0x25, 0x50, 0x44, 0x46, 0x2d]; // "%PDF-"

/** True when the bytes start with "%PDF-". */
export function hasPdfMagicBytes(bytes: Uint8Array): boolean {
  if (bytes.length < PDF_MAGIC_BYTES.length) return false;
  return PDF_MAGIC_BYTES.every((expected, index) => bytes[index] === expected);
}

/** A display-safe file name: no folders or control characters, at most 80 characters, ends in .pdf. */
export function sanitizeUploadFilename(name: string): string {
  const baseName = name.split(/[\\/]/).pop() ?? "";
  const cleaned = baseName
    .replace(/[\u0000-\u001f\u007f"<>|:*?]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const withoutExtension = cleaned.replace(/\.pdf$/i, "").slice(0, 76).trim();
  return `${withoutExtension || "bill"}.pdf`;
}

/** Plain-English reason a file can't be dropped in, or null if it looks fine (client-side precheck). */
export function describeUploadProblem(file: { name: string; size: number; type: string }): string | null {
  const looksLikePdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
  if (!looksLikePdf) return "That file isn't a PDF. Please choose a .pdf file.";
  if (file.size > MAX_UPLOAD_PDF_BYTES) return "That file is over 500 KB. Please pick a smaller PDF.";
  if (file.size === 0) return "That file is empty.";
  return null;
}
