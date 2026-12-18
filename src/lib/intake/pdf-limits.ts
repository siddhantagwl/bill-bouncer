/**
 * A cheap look inside a PDF BEFORE PDF.js parses it, so a small file that expands into a huge
 * amount of work is turned away in milliseconds instead of stalling the server. OWNER: checks module.
 *
 * PDF.js parses on the main thread, so a timeout can't stop work that never yields. What it has to
 * chew through is bounded here instead:
 * - Every compressed stream is inflated with a hard output cap (streaming, stopped as soon as the
 *   running total passes the budget), so a 150 KB file that inflates to 50 MB never reaches PDF.js.
 * - Page content is weighed by how often pages use it: 20 pages sharing one stream, or one page
 *   listing the same stream many times, count every use.
 * - Filters that can expand data without a cheap way to measure it here (LZW, run-length, or a
 *   compressed filter behind another one) and encrypted files (their streams can't be measured
 *   without decrypting) are not read automatically: someone looks at them.
 * - Page content that draws other drawings ("form XObjects", the `Do` operator) is limited: the
 *   number of drawings invoked times the largest one is capped, and a drawing that draws other
 *   drawings is not read automatically, so content can't be multiplied by repetition or nesting.
 *
 * Nothing here executes the PDF; it only reads bytes.
 */
import { createInflate } from "node:zlib";

/** Total bytes all streams may inflate to. Real invoices are far below this (tens of KB). */
export const MAX_PDF_DECODED_BYTES = 2 * 1024 * 1024;
/** Page content summed over every page's use of it. */
export const MAX_PDF_PAGE_CONTENT_WORK_BYTES = 4 * 1024 * 1024;
/** How many drawings (form XObjects) page content may invoke, times the largest one, at most. */
export const MAX_PDF_FORM_WORK_BYTES = 4 * 1024 * 1024;

export type PdfShapeVerdict =
  | { ok: true; decodedBytes: number }
  | { ok: false; reason: "too-much-content" | "unsupported-encoding" | "encrypted" };

const COMPRESSED_FILTERS = new Set(["FlateDecode", "Fl"]);
const UNMEASURABLE_FILTERS = new Set(["LZWDecode", "LZW", "RunLengthDecode", "RL"]);

interface RawStream {
  /** 'N G' of the object holding the stream, when its header was found. */
  objectRef: string | null;
  dictionary: string;
  /** The stream's bytes by its /Length, when that is a plain number and fits the file. */
  byLength: Uint8Array | null;
  /** The stream's bytes up to the next 'endstream' (what PDF.js falls back to). */
  byEndKeyword: Uint8Array;
}

function readStreamFilters(dictionary: string): string[] {
  const filter = /\/Filter\s*(\[[^\]]*\]|\/[A-Za-z0-9]+)/.exec(dictionary)?.[1] ?? "";
  return [...filter.matchAll(/\/([A-Za-z0-9]+)/g)].map((match) => match[1]);
}

/** Finds every `stream ... endstream` with the dictionary in front of it. Latin-1 keeps byte offsets. */
function findRawStreams(bytes: Uint8Array): RawStream[] {
  const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("latin1");
  const streams: RawStream[] = [];
  const streamKeyword = /stream(\r\n|\n|\r)/g;
  for (let match = streamKeyword.exec(text); match !== null; match = streamKeyword.exec(text)) {
    const keywordAt = match.index;
    // 'endstream' also ends in 'stream'; skip it.
    if (text.slice(Math.max(0, keywordAt - 3), keywordAt) === "end") continue;
    const dataStart = keywordAt + match[0].length;
    const dictionaryStart = text.lastIndexOf("obj", keywordAt);
    const dictionary = text.slice(dictionaryStart < 0 ? Math.max(0, keywordAt - 2_000) : dictionaryStart, keywordAt);
    const header = dictionaryStart < 0 ? null : /(\d+)\s+(\d+)\s+$/.exec(text.slice(Math.max(0, dictionaryStart - 24), dictionaryStart));
    const endAt = text.indexOf("endstream", dataStart);
    const dataEnd = endAt < 0 ? text.length : endAt;
    const declaredLength = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dictionary)?.[1];
    const length = declaredLength === undefined ? null : Number(declaredLength);
    streams.push({
      objectRef: header ? `${header[1]} ${header[2]}` : null,
      dictionary,
      byLength: length !== null && dataStart + length <= text.length ? bytes.subarray(dataStart, dataStart + length) : null,
      byEndKeyword: bytes.subarray(dataStart, dataEnd),
    });
    streamKeyword.lastIndex = dataEnd;
  }
  return streams;
}

/**
 * Inflates `data` and returns how many bytes came out, stopping as soon as that passes `limit`
 * (then returns limit + 1). Damaged data counts what came out before the damage, as PDF.js would.
 */
function countInflatedBytes(data: Uint8Array, limit: number, keepUpTo: number): Promise<{ bytes: number; head: Buffer }> {
  return new Promise((resolve) => {
    const inflate = createInflate();
    let bytes = 0;
    const kept: Buffer[] = [];
    let keptBytes = 0;
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve({ bytes, head: Buffer.concat(kept) });
    };
    inflate.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (keptBytes < keepUpTo) {
        kept.push(chunk.subarray(0, keepUpTo - keptBytes));
        keptBytes += Math.min(chunk.length, keepUpTo - keptBytes);
      }
      if (bytes > limit) {
        bytes = limit + 1;
        inflate.destroy();
        finish();
      }
    });
    inflate.on("end", finish);
    inflate.on("close", finish);
    // zlib reports damaged data as an 'error' event; what was inflated before it still counts.
    inflate.on("error", finish);
    inflate.end(Buffer.from(data.buffer, data.byteOffset, data.byteLength));
  });
}

/** Page-content operators that invoke a drawing (`/Name Do`). */
function countDrawingInvocations(content: string): number {
  return content.match(/\/[^\s/<>[\]()]+\s+Do\b/g)?.length ?? 0;
}

/** How many times page dictionaries list each object as content ('/Contents 4 0 R' or '/Contents [4 0 R 4 0 R]'). */
function countContentReferences(sources: string[]): Map<string, number> {
  const uses = new Map<string, number>();
  for (const source of sources) {
    for (const match of source.matchAll(/\/Contents\s*(\[[^\]]*\]|\d+\s+\d+\s+R)/g)) {
      for (const ref of match[1].matchAll(/(\d+)\s+(\d+)\s+R/g)) {
        const key = `${ref[1]} ${ref[2]}`;
        uses.set(key, (uses.get(key) ?? 0) + 1);
      }
    }
  }
  return uses;
}

interface MeasuredStream {
  objectRef: string | null;
  decodedBytes: number;
  isForm: boolean;
  drawingInvocations: number;
}

/** Stream content is only kept (for counting `Do`) up to this much per stream. */
const KEEP_FOR_OPERATOR_SCAN_BYTES = 512 * 1024;

export async function measurePdfShape(bytes: Uint8Array): Promise<PdfShapeVerdict> {
  const rawText = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("latin1");
  if (/\/Encrypt\s/.test(rawText)) return { ok: false, reason: "encrypted" };

  let decodedBytes = 0;
  const measured: MeasuredStream[] = [];
  // Object dictionaries can sit inside compressed object streams; their text is searched too.
  const dictionarySources = [rawText];
  for (const stream of findRawStreams(bytes)) {
    const filters = readStreamFilters(stream.dictionary);
    if (filters.some((filter) => UNMEASURABLE_FILTERS.has(filter))) return { ok: false, reason: "unsupported-encoding" };
    const compressedAt = filters.findIndex((filter) => COMPRESSED_FILTERS.has(filter));
    if (compressedAt > 0) return { ok: false, reason: "unsupported-encoding" };

    let streamBytes: number;
    let content: string;
    if (compressedAt === 0) {
      const remaining = MAX_PDF_DECODED_BYTES - decodedBytes;
      // PDF.js may read either span; count the larger.
      const spans = stream.byLength && stream.byLength.byteLength !== stream.byEndKeyword.byteLength ? [stream.byLength, stream.byEndKeyword] : [stream.byEndKeyword];
      const inflated = await Promise.all(spans.map((span) => countInflatedBytes(span, remaining, KEEP_FOR_OPERATOR_SCAN_BYTES)));
      const largest = inflated.reduce((best, candidate) => (candidate.bytes > best.bytes ? candidate : best));
      streamBytes = largest.bytes;
      content = largest.head.toString("latin1");
    } else {
      // Unfiltered, or image/text encodings that don't expand much (or aren't parsed for text).
      streamBytes = Math.max(stream.byLength?.byteLength ?? 0, stream.byEndKeyword.byteLength);
      content = filters.length === 0 ? Buffer.from(stream.byEndKeyword.subarray(0, KEEP_FOR_OPERATOR_SCAN_BYTES)).toString("latin1") : "";
    }
    decodedBytes += streamBytes;
    if (decodedBytes > MAX_PDF_DECODED_BYTES) return { ok: false, reason: "too-much-content" };

    const isForm = /\/Subtype\s*\/Form\b/.test(stream.dictionary);
    const drawingInvocations = countDrawingInvocations(content);
    // A drawing that draws other drawings could multiply content without limit.
    if (isForm && drawingInvocations > 0) return { ok: false, reason: "unsupported-encoding" };
    if (/\/Type\s*\/ObjStm\b/.test(stream.dictionary)) dictionarySources.push(content);
    measured.push({ objectRef: stream.objectRef, decodedBytes: streamBytes, isForm, drawingInvocations });
  }

  // Page content counts once for every page (or repeated entry) that uses it.
  const contentUses = countContentReferences(dictionarySources);
  const usesOf = (stream: MeasuredStream) => Math.max(1, stream.objectRef ? (contentUses.get(stream.objectRef) ?? 0) : 0);
  const pageWork = measured.filter((stream) => !stream.isForm).reduce((sum, stream) => sum + stream.decodedBytes * (contentUses.has(stream.objectRef ?? "") ? usesOf(stream) : 0), 0);
  if (pageWork > MAX_PDF_PAGE_CONTENT_WORK_BYTES) return { ok: false, reason: "too-much-content" };

  const invocations = measured.filter((stream) => !stream.isForm).reduce((sum, stream) => sum + stream.drawingInvocations * usesOf(stream), 0);
  const largestFormBytes = measured.filter((stream) => stream.isForm).reduce((largest, stream) => Math.max(largest, stream.decodedBytes), 0);
  if (invocations * largestFormBytes > MAX_PDF_FORM_WORK_BYTES) return { ok: false, reason: "too-much-content" };
  return { ok: true, decodedBytes };
}
