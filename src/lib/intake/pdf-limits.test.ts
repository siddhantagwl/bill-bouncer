import { describe, expect, it } from "vitest";
import { getInboxBills } from "@/lib/seed";
import { measurePdfShape } from "./pdf-limits";
import { buildSharedContentBombPdf } from "./test-support/hostile-pdfs";

const MB = 1024 * 1024;

describe("measurePdfShape (before PDF.js parses anything)", () => {
  it("turns away a 150 KB PDF whose one stream inflates to 50 MB, in milliseconds", async () => {
    const bomb = buildSharedContentBombPdf({ inflatedBytes: 50 * MB, pages: 20 });
    expect(bomb.byteLength).toBeLessThan(500 * 1024);
    const startedAt = performance.now();
    expect(await measurePdfShape(bomb)).toEqual({ ok: false, reason: "too-much-content" });
    expect(performance.now() - startedAt).toBeLessThan(500);
  });

  it("counts content once per page that uses it: 20 pages sharing a 1 MB stream are too much", async () => {
    expect(await measurePdfShape(buildSharedContentBombPdf({ inflatedBytes: 1 * MB, pages: 1 }))).toMatchObject({ ok: true });
    expect(await measurePdfShape(buildSharedContentBombPdf({ inflatedBytes: 1 * MB, pages: 20 }))).toEqual({ ok: false, reason: "too-much-content" });
  });

  it("counts a stream listed many times in one page's contents every time", async () => {
    expect(await measurePdfShape(buildSharedContentBombPdf({ inflatedBytes: 512 * 1024, pages: 1, repeatsPerPage: 40 }))).toEqual({
      ok: false,
      reason: "too-much-content",
    });
  });

  it("doesn't read encrypted PDFs or LZW-compressed streams automatically", async () => {
    const encrypted = Buffer.from("%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R /Encrypt 2 0 R >>\n%%EOF\n");
    expect(await measurePdfShape(encrypted)).toEqual({ ok: false, reason: "encrypted" });
    const lzw = Buffer.from("%PDF-1.7\n1 0 obj\n<< /Length 4 /Filter /LZWDecode >>\nstream\nabcd\nendstream\nendobj\n%%EOF\n");
    expect(await measurePdfShape(lzw)).toEqual({ ok: false, reason: "unsupported-encoding" });
  });

  it("accepts every seeded bill PDF", async () => {
    for (const bill of getInboxBills()) {
      if (!bill.attachment) continue;
      expect(await measurePdfShape(Buffer.from(bill.attachment.pdfBase64, "base64")), bill.id).toMatchObject({ ok: true });
    }
  });
});
