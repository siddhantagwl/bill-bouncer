import { describe, expect, it, vi } from "vitest";
import { readPdfAttachment } from "./pdf";

// A PDF that never finishes parsing: getDocumentProxy hangs.
vi.mock("unpdf", () => ({
  getDocumentProxy: () => new Promise(() => {}),
  extractText: vi.fn(),
  extractTextItems: vi.fn(),
  extractLinks: vi.fn(),
}));

describe("readPdfAttachment timeout", () => {
  it("gives up after the timeout and asks for a person ('unreadable-pdf')", async () => {
    const started = Date.now();
    const reading = await readPdfAttachment(Buffer.from("%PDF-1.7 slow").toString("base64"), { maxPdfBytes: 1024, timeoutMs: 50 });
    expect(reading.needsPerson).toBe("unreadable-pdf");
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});
