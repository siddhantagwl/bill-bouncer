import { describe, expect, it } from "vitest";
import { describeUploadProblem, hasPdfMagicBytes, MAX_UPLOAD_PDF_BYTES, sanitizeUploadFilename } from "./pdf-upload";

describe("hasPdfMagicBytes", () => {
  it("accepts bytes that start with %PDF-", () => {
    expect(hasPdfMagicBytes(new TextEncoder().encode("%PDF-1.7\n..."))).toBe(true);
  });
  it("rejects anything else, including short input", () => {
    expect(hasPdfMagicBytes(new TextEncoder().encode("<html>"))).toBe(false);
    expect(hasPdfMagicBytes(new TextEncoder().encode("%PDF"))).toBe(false);
    expect(hasPdfMagicBytes(new Uint8Array())).toBe(false);
  });
});

describe("sanitizeUploadFilename", () => {
  it("drops folders and unsafe characters and keeps a .pdf ending", () => {
    expect(sanitizeUploadFilename("C:\\Users\\me\\invoice <1>.PDF")).toBe("invoice 1.pdf");
    expect(sanitizeUploadFilename("../../etc/passwd")).toBe("passwd.pdf");
    expect(sanitizeUploadFilename("")).toBe("bill.pdf");
  });
  it("caps long names", () => {
    expect(sanitizeUploadFilename(`${"a".repeat(300)}.pdf`).length).toBeLessThanOrEqual(80);
  });
});

describe("describeUploadProblem", () => {
  it("explains non-PDFs, big files and empty files", () => {
    expect(describeUploadProblem({ name: "x.png", size: 10, type: "image/png" })).toMatch(/isn't a PDF/);
    expect(describeUploadProblem({ name: "x.pdf", size: MAX_UPLOAD_PDF_BYTES + 1, type: "application/pdf" })).toMatch(/500 KB/);
    expect(describeUploadProblem({ name: "x.pdf", size: 0, type: "application/pdf" })).toMatch(/empty/);
    expect(describeUploadProblem({ name: "x.pdf", size: 100, type: "" })).toBeNull();
  });
});
