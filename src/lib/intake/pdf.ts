/**
 * Reads a PDF attachment's text layer with unpdf (PDF.js), with a size cap and a timeout. Flags
 * text a person wouldn't see: font under 4pt (`pdf-tiny-font`; the text layer has no colors, so
 * "white" text shows up as tiny text) or outside the page box (`pdf-off-page`). Collects link
 * annotations. Nothing in the PDF is executed or fetched.
 *
 * Note: PDF.js already drops glyphs that sit entirely outside the page from the text layer, so
 * `pdf-off-page` catches text that runs over the page edge; text fully off the page never
 * reaches anyone, the extractor included.
 */
import { extractLinks, extractText, extractTextItems, getDocumentProxy, type StructuredTextItem } from "unpdf";
import type { IntakeResult } from "@/lib/domain/types";
import { findUrlsInText, isWebAddress } from "./links";
import { collapseToOneLine, findZeroWidthTextByLine, normalizeTextLayout, stripInvisibleChars, type FoundHiddenText } from "./text";

type PdfDocument = Awaited<ReturnType<typeof getDocumentProxy>>;

export interface PdfReadOptions {
  maxPdfBytes: number;
  timeoutMs: number;
}

export interface PdfReading {
  pdf: { pages: number; hasTextLayer: boolean };
  /** The text layer without the text flagged as hidden. */
  visibleText: string;
  hidden: FoundHiddenText[];
  /** Link annotations plus web addresses written in the text (never fetched). */
  links: string[];
  needsPerson: IntakeResult["needsPerson"];
}

/** Bills are a few pages; a PDF with hundreds of pages is not read past this. */
const MAX_PAGES_READ = 20;
/** Text under 4pt can't be read on a printed or on-screen invoice. */
const TINY_PDF_FONT_PT = 4;
/** Text may touch the page edge by this much before it counts as off the page. */
const PAGE_EDGE_TOLERANCE_PT = 2;

/** Errors PDF.js raises for files it can't read (corrupt, encrypted, not a PDF). */
const PDF_READ_ERROR_NAMES = new Set([
  "InvalidPDFException",
  "PasswordException",
  "FormatError",
  "UnknownErrorException",
  "MissingPDFException",
  "UnexpectedResponseException",
  "ResponseException",
  "AbortException",
]);

function isPdfReadError(error: unknown): boolean {
  return error instanceof Error && PDF_READ_ERROR_NAMES.has(error.name);
}

/** Thrown inside an abandoned (timed-out) read so it stops early; nobody is waiting for it. */
class PdfReadAbandonedError extends Error {
  constructor() {
    super("PDF read abandoned after the timeout");
    this.name = "PdfReadAbandonedError";
  }
}

interface PdfReadControl {
  abandoned: boolean;
}

interface PdfTextLayer {
  pages: number;
  text: string;
  items: StructuredTextItem[][];
  links: string[];
  /** [x1, y1, x2, y2] of each page read, in PDF user space. */
  pageBoxes: number[][];
}

function unreadablePdfReading(needsPerson: NonNullable<IntakeResult["needsPerson"]>, pages = 0): PdfReading {
  return { pdf: { pages, hasTextLayer: false }, visibleText: "", hidden: [], links: [], needsPerson };
}

function normalizePdfBase64(pdfBase64: string): string {
  return pdfBase64.replace(/^data:[^,]*,/, "").replace(/\s+/g, "");
}

/** Decoded size of a base64 string, computed without decoding it. */
function decodedBase64Length(base64: string): number {
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  return Math.floor((base64.length * 3) / 4) - padding;
}

/** Resolves with the work's result, or with 'timed-out' if it takes longer than `timeoutMs`. */
export async function raceWithTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T | "timed-out"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timed-out">((resolve) => {
    timer = setTimeout(() => resolve("timed-out"), timeoutMs);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function stopIfPdfReadAbandoned(control: PdfReadControl): void {
  if (control.abandoned) throw new PdfReadAbandonedError();
}

async function readPdfTextLayer(bytes: Uint8Array, control: PdfReadControl): Promise<PdfTextLayer> {
  const document: PdfDocument = await getDocumentProxy(bytes, { verbosity: 0 });
  try {
    stopIfPdfReadAbandoned(control);
    const pages = Array.from({ length: Math.min(document.numPages, MAX_PAGES_READ) }, (_, i) => i + 1);
    const { text } = await extractText(document, { mergePages: true, pages });
    stopIfPdfReadAbandoned(control);
    const { items } = await extractTextItems(document, { pages });
    stopIfPdfReadAbandoned(control);
    const { links } = await extractLinks(document, { pages });
    const pageBoxes: number[][] = [];
    for (const pageNumber of pages) pageBoxes.push((await document.getPage(pageNumber)).view);
    return { pages: document.numPages, text, items, links: links.flat(), pageBoxes };
  } finally {
    await document.loadingTask.destroy();
  }
}

function isOutsidePageBox(item: StructuredTextItem, box: number[]): boolean {
  const [x1, y1, x2, y2] = box;
  const left = Math.min(x1, x2) - PAGE_EDGE_TOLERANCE_PT;
  const right = Math.max(x1, x2) + PAGE_EDGE_TOLERANCE_PT;
  const bottom = Math.min(y1, y2) - PAGE_EDGE_TOLERANCE_PT;
  const top = Math.max(y1, y2) + PAGE_EDGE_TOLERANCE_PT;
  return item.x < left || item.x + item.width > right || item.y < bottom || item.y + item.height > top;
}

function hiddenReasonForPdfItem(item: StructuredTextItem, box: number[] | undefined): FoundHiddenText["reason"] | null {
  if (item.str.trim() === "") return null;
  if (item.fontSize < TINY_PDF_FONT_PT) return "pdf-tiny-font";
  if (box && isOutsidePageBox(item, box)) return "pdf-off-page";
  return null;
}

interface PdfHiddenScan {
  hidden: FoundHiddenText[];
  /** Per page, per item: is this item hidden? */
  hiddenItemFlags: boolean[][];
}

/** Consecutive hidden items with the same reason on one page become one finding. */
function findHiddenPdfText(items: StructuredTextItem[][], pageBoxes: number[][]): PdfHiddenScan {
  const hidden: FoundHiddenText[] = [];
  const hiddenItemFlags: boolean[][] = [];
  items.forEach((pageItems, pageIndex) => {
    let open: { reason: FoundHiddenText["reason"]; parts: string[] } | null = null;
    const closeOpen = () => {
      const text = open ? collapseToOneLine(stripInvisibleChars(open.parts.join(" "))) : "";
      if (open && text) hidden.push({ reason: open.reason, text });
      open = null;
    };
    hiddenItemFlags.push(
      pageItems.map((item) => {
        const reason = hiddenReasonForPdfItem(item, pageBoxes[pageIndex]);
        if (reason === null) {
          if (item.str.trim() !== "") closeOpen();
          return false;
        }
        if (open && open.reason !== reason) closeOpen();
        open ??= { reason, parts: [] };
        open.parts.push(item.str);
        return true;
      }),
    );
    closeOpen();
  });
  return { hidden, hiddenItemFlags };
}

/** The text layer rebuilt the way unpdf's extractText builds it, leaving out hidden items. */
function rebuildVisiblePdfText(items: StructuredTextItem[][], hiddenItemFlags: boolean[][]): string {
  const pages = items.map((pageItems, pageIndex) =>
    pageItems.map((item, itemIndex) => (hiddenItemFlags[pageIndex][itemIndex] ? "" : item.str) + (item.hasEOL ? "\n" : "")).join(""),
  );
  return normalizeTextLayout(pages.join("\n"));
}

/**
 * Reads one PDF attachment. Over the size cap -> 'too-large'; not a readable PDF, or slower than
 * the timeout -> 'unreadable-pdf'; no text layer at all (a scan) -> 'image-only-pdf'.
 */
export async function readPdfAttachment(pdfBase64: string, options: PdfReadOptions): Promise<PdfReading> {
  const base64 = normalizePdfBase64(pdfBase64);
  if (decodedBase64Length(base64) > options.maxPdfBytes) return unreadablePdfReading("too-large");
  // A fresh copy: PDF.js takes ownership of the bytes it is given.
  const bytes = new Uint8Array(Buffer.from(base64, "base64"));
  if (bytes.byteLength > options.maxPdfBytes) return unreadablePdfReading("too-large");
  if (bytes.byteLength === 0) return unreadablePdfReading("unreadable-pdf");

  const control: PdfReadControl = { abandoned: false };
  let layer: PdfTextLayer | "timed-out";
  try {
    layer = await raceWithTimeout(readPdfTextLayer(bytes, control), options.timeoutMs);
  } catch (error) {
    if (isPdfReadError(error)) return unreadablePdfReading("unreadable-pdf");
    throw error;
  }
  if (layer === "timed-out") {
    control.abandoned = true;
    return unreadablePdfReading("unreadable-pdf");
  }

  const hasTextLayer = layer.text.trim() !== "";
  if (!hasTextLayer) return unreadablePdfReading("image-only-pdf", layer.pages);

  const { hidden, hiddenItemFlags } = findHiddenPdfText(layer.items, layer.pageBoxes);
  const textLayer = hidden.length > 0 ? rebuildVisiblePdfText(layer.items, hiddenItemFlags) : normalizeTextLayout(layer.text);
  hidden.push(...findZeroWidthTextByLine(textLayer));
  const visibleText = normalizeTextLayout(stripInvisibleChars(textLayer));

  return {
    pdf: { pages: layer.pages, hasTextLayer },
    visibleText,
    hidden,
    links: [...layer.links.filter(isWebAddress), ...findUrlsInText(visibleText), ...hidden.flatMap((h) => findUrlsInText(h.text))],
    needsPerson: null,
  };
}
