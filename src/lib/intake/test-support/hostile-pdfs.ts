/**
 * TEST SUPPORT ONLY. Hand-built PDFs a hostile visitor could upload: small files whose content
 * expands into a lot of work for the parser. Written byte by byte (no pdf-lib), so each test
 * controls exactly how the content is stored and reused.
 */
import { deflateSync } from "node:zlib";

/** Page content that repeats one short text operation until it is `bytes` long. */
function repeatedTextContent(bytes: number): Buffer {
  const unit = Buffer.from("BT /F1 12 Tf 72 720 Td (AAAAAAAA) Tj ET\n");
  const content = Buffer.alloc(bytes);
  for (let at = 0; at < content.length; at += unit.length) unit.copy(content, at, 0, Math.min(unit.length, content.length - at));
  return content;
}

interface BombOptions {
  /** How many bytes the one content stream inflates to. */
  inflatedBytes: number;
  /** How many pages point at that one stream. */
  pages: number;
  /** How many times each page lists the stream in its /Contents array. */
  repeatsPerPage?: number;
}

/** One FlateDecode content stream shared by every page (and optionally listed many times per page). */
export function buildSharedContentBombPdf(options: BombOptions): Uint8Array {
  const compressed = deflateSync(repeatedTextContent(options.inflatedBytes), { level: 9 });
  const repeats = options.repeatsPerPage ?? 1;
  const contents = repeats === 1 ? "4 0 R" : `[${Array.from({ length: repeats }, () => "4 0 R").join(" ")}]`;
  const kids = Array.from({ length: options.pages }, (_, index) => `${5 + index} 0 R`).join(" ");
  const bodies: (string | Buffer)[] = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${kids}] /Count ${options.pages} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    Buffer.concat([Buffer.from(`<< /Length ${compressed.length} /Filter /FlateDecode >>\nstream\n`), compressed, Buffer.from("\nendstream")]),
    ...Array.from(
      { length: options.pages },
      () => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contents} >>`,
    ),
  ];
  return assemblePdf(bodies);
}

/** Writes numbered objects, an xref table and a trailer around the bodies. */
function assemblePdf(bodies: (string | Buffer)[]): Uint8Array {
  const parts: Buffer[] = [Buffer.from("%PDF-1.7\n")];
  const offsets: number[] = [];
  let length = parts[0].length;
  bodies.forEach((body, index) => {
    offsets.push(length);
    const chunk = Buffer.concat([Buffer.from(`${index + 1} 0 obj\n`), typeof body === "string" ? Buffer.from(body) : body, Buffer.from("\nendobj\n")]);
    parts.push(chunk);
    length += chunk.length;
  });
  const xref = [`xref\n0 ${bodies.length + 1}\n0000000000 65535 f \n`, ...offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`)].join("");
  parts.push(Buffer.from(`${xref}trailer\n<< /Size ${bodies.length + 1} /Root 1 0 R >>\nstartxref\n${length}\n%%EOF\n`));
  return new Uint8Array(Buffer.concat(parts));
}

export function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}
