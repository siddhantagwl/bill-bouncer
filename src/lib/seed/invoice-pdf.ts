/**
 * Prints an InvoiceDocument as a one-page PDF with pdf-lib (standard fonts, no embedding, so files
 * stay small). Output is byte-for-byte deterministic: the document info dates come from the
 * document, and pdf-lib's internal key suffixes come from its own fixed-seed generator.
 *
 * Everything meant for a person is at least 7 pt and inside the page box (intake treats text
 * under 4 pt or off the page as hidden). The only exception is `hiddenText`: 1.5 pt white text,
 * which is exactly what a scammer would hide for an AI to read.
 * OWNER: seed module.
 */
import { PDFDocument, PDFString, StandardFonts, rgb, type PDFFont, type PDFPage, type RGB } from "pdf-lib";
import {
  formatInvoiceDate,
  formatInvoiceMoney,
  formatInvoiceQuantity,
  assertInvoiceArithmetic,
  type InvoiceDocument,
  type InvoiceLayout,
} from "./invoice-document";

const PAGE_WIDTH = 612;
const PAGE_HEIGHT = 792;
const MARGIN = 50;
const RIGHT_EDGE = PAGE_WIDTH - MARGIN;
const CONTENT_WIDTH = RIGHT_EDGE - MARGIN;
/** Below this the footer lives; body content must stay above it. */
const LOWEST_BODY_Y = 96;
const HIDDEN_TEXT_SIZE = 1.5;
const MAX_LINES_PER_INVOICE = 16;

const INK = rgb(0.12, 0.16, 0.2);
const MUTED = rgb(0.32, 0.38, 0.43);
const RULE = rgb(0.72, 0.75, 0.79);
const WHITE = rgb(1, 1, 1);

type FontFamily = "helvetica" | "times" | "courier";
type HeaderStyle = "split" | "band" | "centered" | "ticket" | "notice";
type TableStyle = "ruled" | "boxed" | "dashed";

interface LayoutPreset {
  family: FontFamily;
  header: HeaderStyle;
  table: TableStyle;
}

const LAYOUT_PRESETS: Record<InvoiceLayout, LayoutPreset> = {
  classic: { family: "helvetica", header: "split", table: "ruled" },
  band: { family: "helvetica", header: "band", table: "boxed" },
  statement: { family: "times", header: "centered", table: "ruled" },
  ticket: { family: "courier", header: "ticket", table: "dashed" },
  letterhead: { family: "times", header: "centered", table: "boxed" },
  notice: { family: "helvetica", header: "notice", table: "boxed" },
};

const FONT_NAMES: Record<FontFamily, { regular: StandardFonts; bold: StandardFonts }> = {
  helvetica: { regular: StandardFonts.Helvetica, bold: StandardFonts.HelveticaBold },
  times: { regular: StandardFonts.TimesRoman, bold: StandardFonts.TimesRomanBold },
  courier: { regular: StandardFonts.Courier, bold: StandardFonts.CourierBold },
};

interface FontSet {
  regular: PDFFont;
  bold: PDFFont;
  /** Code points the standard (WinAnsi) fonts can draw. */
  supported: Set<number>;
}

function hexToRgb(hex: string): RGB {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!match) throw new Error(`Not a #rrggbb color: ${hex}`);
  return rgb(parseInt(match[1], 16) / 255, parseInt(match[2], 16) / 255, parseInt(match[3], 16) / 255);
}

/** A pale tint of the accent, used only as a background fill behind dark text. */
function tintOf(color: RGB, amount: number): RGB {
  return rgb(
    color.red + (1 - color.red) * amount,
    color.green + (1 - color.green) * amount,
    color.blue + (1 - color.blue) * amount,
  );
}

/** Replaces characters the standard fonts can't draw (emoji, CJK...) with '?', and any whitespace with a space. */
function printableText(text: string, supported: Set<number>): string {
  let out = "";
  for (const char of text) {
    if (/\s/.test(char)) {
      out += " ";
      continue;
    }
    const codePoint = char.codePointAt(0) ?? 0;
    out += supported.has(codePoint) ? char : "?";
  }
  return out;
}

interface TextStyle {
  size: number;
  bold?: boolean;
  color?: RGB;
  align?: "left" | "right" | "center";
}

/** Thin drawing helper: positions are PDF points, origin bottom-left. */
class InvoicePageWriter {
  constructor(
    readonly page: PDFPage,
    readonly fonts: FontSet,
  ) {}

  private font(bold: boolean | undefined): PDFFont {
    return bold ? this.fonts.bold : this.fonts.regular;
  }

  printable(text: string): string {
    return printableText(text, this.fonts.supported);
  }

  widthOf(text: string, size: number, bold?: boolean): number {
    return this.font(bold).widthOfTextAtSize(this.printable(text), size);
  }

  /** Draws one line of text and returns the x where it started. */
  text(text: string, x: number, y: number, style: TextStyle): number {
    const printable = this.printable(text);
    const font = this.font(style.bold);
    const width = font.widthOfTextAtSize(printable, style.size);
    const startX = style.align === "right" ? x - width : style.align === "center" ? x - width / 2 : x;
    if (startX < 0 || startX + width > PAGE_WIDTH + 0.01 || y < 0 || y > PAGE_HEIGHT) {
      throw new Error(`Text would fall outside the page: "${text.slice(0, 40)}"`);
    }
    this.page.drawText(printable, { x: startX, y, size: style.size, font, color: style.color ?? INK });
    return startX;
  }

  /** Greedy word wrap; words longer than the width are split by character. */
  wrap(text: string, size: number, maxWidth: number, bold?: boolean): string[] {
    const words = this.printable(text).split(" ").filter((w) => w.length > 0);
    const lines: string[] = [];
    let current = "";
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (this.widthOf(candidate, size, bold) <= maxWidth) {
        current = candidate;
        continue;
      }
      if (current) lines.push(current);
      if (this.widthOf(word, size, bold) <= maxWidth) {
        current = word;
        continue;
      }
      let piece = "";
      for (const char of word) {
        if (this.widthOf(piece + char, size, bold) > maxWidth) {
          lines.push(piece);
          piece = char;
        } else {
          piece += char;
        }
      }
      current = piece;
    }
    if (current) lines.push(current);
    return lines.length > 0 ? lines : [""];
  }

  /** Draws wrapped text starting at y (baseline of the first line); returns the baseline below the last line. */
  paragraph(text: string, x: number, y: number, maxWidth: number, style: TextStyle & { lineHeight: number }): number {
    let baseline = y;
    for (const line of this.wrap(text, style.size, maxWidth, style.bold)) {
      this.text(line, x, baseline, style);
      baseline -= style.lineHeight;
    }
    return baseline;
  }

  rule(x1: number, x2: number, y: number, opts: { thickness?: number; color?: RGB; dashed?: boolean } = {}): void {
    this.page.drawLine({
      start: { x: x1, y },
      end: { x: x2, y },
      thickness: opts.thickness ?? 0.6,
      color: opts.color ?? RULE,
      dashArray: opts.dashed ? [3, 2] : undefined,
    });
  }

  box(x: number, y: number, width: number, height: number, opts: { border: RGB; borderWidth?: number; fill?: RGB }): void {
    this.page.drawRectangle({
      x,
      y,
      width,
      height,
      borderColor: opts.border,
      borderWidth: opts.borderWidth ?? 0.8,
      color: opts.fill,
    });
  }
}

interface MetaRow {
  label: string;
  value: string;
}

function metaRowsFor(doc: InvoiceDocument): MetaRow[] {
  const rows: MetaRow[] = [];
  if (doc.invoiceNumber !== null) rows.push({ label: doc.labels.number, value: doc.invoiceNumber });
  if (doc.invoiceDate !== null) rows.push({ label: doc.labels.date, value: formatInvoiceDate(doc.invoiceDate, doc.dateStyle) });
  if (doc.dueDate !== null) rows.push({ label: doc.labels.due, value: formatInvoiceDate(doc.dueDate, doc.dateStyle) });
  if (doc.poNumber !== null) rows.push({ label: doc.labels.po, value: doc.poNumber });
  rows.push(...doc.meta);
  return rows;
}

function contactLine(doc: InvoiceDocument): string | null {
  const parts = [doc.supplier.phone ? `Tel ${doc.supplier.phone}` : null, doc.supplier.email].filter(
    (part): part is string => part !== null,
  );
  return parts.length > 0 ? parts.join("   |   ") : null;
}

/** Meta rows as a right-hand column: label on the left, value right-aligned to the margin. */
function drawMetaColumn(w: InvoicePageWriter, rows: MetaRow[], topY: number, labelX: number): number {
  let y = topY;
  for (const row of rows) {
    w.text(row.label, labelX, y, { size: 8.5, color: MUTED });
    w.text(row.value, RIGHT_EDGE, y, { size: 9, bold: true, align: "right" });
    y -= 12.5;
  }
  return y;
}

/** Meta rows as a grid of up to 4 columns (label above value). */
function drawMetaGrid(w: InvoicePageWriter, rows: MetaRow[], topY: number): number {
  const columns = 4;
  const columnWidth = CONTENT_WIDTH / columns;
  let y = topY;
  for (let start = 0; start < rows.length; start += columns) {
    rows.slice(start, start + columns).forEach((row, index) => {
      const x = MARGIN + index * columnWidth;
      w.text(row.label, x, y, { size: 7.5, color: MUTED });
      const valueLines = w.wrap(row.value, 9.5, columnWidth - 8, true);
      valueLines.slice(0, 2).forEach((line, lineIndex) => {
        w.text(line, x, y - 12 - lineIndex * 11, { size: 9.5, bold: true });
      });
    });
    y -= 36;
  }
  return y;
}

function drawSplitHeader(w: InvoicePageWriter, doc: InvoiceDocument, accent: RGB): number {
  const top = 742;
  w.text(doc.supplier.name, MARGIN, top, { size: 17, bold: true, color: accent });
  let left = top - 15;
  if (doc.supplier.tagline) {
    w.text(doc.supplier.tagline, MARGIN, left, { size: 8.5, color: MUTED });
    left -= 13;
  }
  for (const line of doc.supplier.addressLines) {
    w.text(line, MARGIN, left, { size: 9 });
    left -= 11.5;
  }
  const contact = contactLine(doc);
  if (contact) {
    w.text(contact, MARGIN, left, { size: 9 });
    left -= 11.5;
  }
  w.text(doc.title, RIGHT_EDGE, top - 2, { size: 20, bold: true, align: "right" });
  const right = drawMetaColumn(w, metaRowsFor(doc), top - 24, 372);
  const bottom = Math.min(left, right) - 4;
  w.rule(MARGIN, RIGHT_EDGE, bottom, { thickness: 1, color: accent });
  return bottom - 20;
}

function drawBandHeader(w: InvoicePageWriter, doc: InvoiceDocument, accent: RGB): number {
  w.box(MARGIN - 12, 712, CONTENT_WIDTH + 24, 58, { border: tintOf(accent, 0.6), fill: tintOf(accent, 0.88) });
  w.text(doc.supplier.name, MARGIN, 744, { size: 18, bold: true, color: accent });
  if (doc.supplier.tagline) w.text(doc.supplier.tagline, MARGIN, 728, { size: 8.5 });
  w.text(doc.title, RIGHT_EDGE, 744, { size: 18, bold: true, color: accent, align: "right" });
  let y = 696;
  if (doc.supplier.addressLines.length > 0) {
    w.text(doc.supplier.addressLines.join(", "), MARGIN, y, { size: 8.5, color: MUTED });
    y -= 11;
  }
  const contact = contactLine(doc);
  if (contact) {
    w.text(contact, MARGIN, y, { size: 8.5, color: MUTED });
    y -= 11;
  }
  const afterGrid = drawMetaGrid(w, metaRowsFor(doc), y - 14);
  w.rule(MARGIN, RIGHT_EDGE, afterGrid + 10, { thickness: 0.8, color: accent });
  return afterGrid - 8;
}

function drawCenteredHeader(w: InvoicePageWriter, doc: InvoiceDocument, accent: RGB): number {
  const center = PAGE_WIDTH / 2;
  let y = 744;
  w.text(doc.supplier.name, center, y, { size: 18, bold: true, color: accent, align: "center" });
  y -= 14;
  if (doc.supplier.tagline) {
    w.text(doc.supplier.tagline, center, y, { size: 8.5, color: MUTED, align: "center" });
    y -= 11.5;
  }
  if (doc.supplier.addressLines.length > 0) {
    w.text(doc.supplier.addressLines.join("  -  "), center, y, { size: 8.5, align: "center" });
    y -= 11.5;
  }
  const contact = contactLine(doc);
  if (contact) {
    w.text(contact, center, y, { size: 8.5, align: "center" });
    y -= 11.5;
  }
  w.rule(MARGIN, RIGHT_EDGE, y, { thickness: 1.2, color: accent });
  y -= 26;
  w.text(doc.title, MARGIN, y, { size: 15, bold: true });
  const metaBottom = drawMetaColumn(w, metaRowsFor(doc), y, 372);
  return Math.min(metaBottom, y - 14) - 10;
}

function drawTicketHeader(w: InvoicePageWriter, doc: InvoiceDocument, accent: RGB): number {
  let y = 744;
  w.text(doc.supplier.name.toUpperCase(), MARGIN, y, { size: 13, bold: true, color: accent });
  w.text(doc.title, RIGHT_EDGE, y, { size: 13, bold: true, align: "right" });
  y -= 14;
  for (const line of doc.supplier.addressLines) {
    w.text(line, MARGIN, y, { size: 8.5 });
    y -= 11;
  }
  const contact = contactLine(doc);
  if (contact) {
    w.text(contact, MARGIN, y, { size: 8.5 });
    y -= 11;
  }
  y -= 4;
  w.rule(MARGIN, RIGHT_EDGE, y, { dashed: true, color: INK });
  y -= 15;
  const metaBottom = drawMetaColumn(w, metaRowsFor(doc), y, 330);
  return metaBottom - 6;
}

function drawNoticeHeader(w: InvoicePageWriter, doc: InvoiceDocument, accent: RGB): number {
  let y = 748;
  w.text(doc.supplier.name, MARGIN, y, { size: 11, bold: true, color: accent });
  y -= 12;
  for (const line of doc.supplier.addressLines) {
    w.text(line, MARGIN, y, { size: 8 });
    y -= 10;
  }
  const contact = contactLine(doc);
  if (contact) {
    w.text(contact, MARGIN, y, { size: 8 });
    y -= 10;
  }
  y -= 10;
  w.box(MARGIN, y - 34, CONTENT_WIDTH, 34, { border: accent, borderWidth: 1.4 });
  w.text(doc.title, PAGE_WIDTH / 2, y - 22, { size: 16, bold: true, color: accent, align: "center" });
  y -= 52;
  const metaBottom = drawMetaColumn(w, metaRowsFor(doc), y, 330);
  return metaBottom - 6;
}

function drawParties(w: InvoicePageWriter, doc: InvoiceDocument, topY: number): number {
  w.text("BILL TO", MARGIN, topY, { size: 8, bold: true, color: MUTED });
  let left = topY - 12;
  for (const line of doc.billTo) {
    w.text(line, MARGIN, left, { size: 9.5 });
    left -= 11.5;
  }
  let right = left;
  if (doc.shipTo) {
    w.text("SHIP TO", 320, topY, { size: 8, bold: true, color: MUTED });
    right = topY - 12;
    for (const line of doc.shipTo) {
      w.text(line, 320, right, { size: 9.5 });
      right -= 11.5;
    }
  }
  return Math.min(left, right) - 12;
}

function drawNotices(w: InvoicePageWriter, doc: InvoiceDocument, topY: number, accent: RGB): number {
  let y = topY;
  for (const notice of doc.notices) {
    const textWidth = CONTENT_WIDTH - (notice.boxed ? 20 : 0);
    const lines = w.wrap(notice.text, 9.5, textWidth);
    const headingHeight = notice.heading ? 14 : 0;
    const height = headingHeight + lines.length * 12 + (notice.boxed ? 14 : 2);
    if (notice.boxed) w.box(MARGIN, y - height + 9, CONTENT_WIDTH, height, { border: accent, borderWidth: 1.2 });
    const x = notice.boxed ? MARGIN + 10 : MARGIN;
    let baseline = notice.boxed ? y - 6 : y;
    if (notice.heading) {
      w.text(notice.heading, x, baseline, { size: 10, bold: true, color: accent });
      baseline -= 14;
    }
    for (const line of lines) {
      w.text(line, x, baseline, { size: 9.5 });
      baseline -= 12;
    }
    y -= height + 8;
  }
  return y;
}

const COLUMN = {
  descriptionX: MARGIN,
  descriptionWidth: 262,
  quantityRight: 372,
  unitX: 382,
  unitPriceRight: 478,
  amountRight: RIGHT_EDGE,
};

function drawLineTable(w: InvoicePageWriter, doc: InvoiceDocument, style: TableStyle, topY: number): number {
  const tableTop = topY + 12;
  const headerStyle: TextStyle = { size: 8.5, bold: true, color: MUTED };
  w.text("Description", COLUMN.descriptionX + (style === "boxed" ? 6 : 0), topY, headerStyle);
  w.text("Qty", COLUMN.quantityRight, topY, { ...headerStyle, align: "right" });
  w.text("Unit", COLUMN.unitX, topY, headerStyle);
  w.text("Unit price", COLUMN.unitPriceRight, topY, { ...headerStyle, align: "right" });
  w.text("Amount", COLUMN.amountRight - (style === "boxed" ? 6 : 0), topY, { ...headerStyle, align: "right" });
  let y = topY - 6;
  w.rule(MARGIN, RIGHT_EDGE, y, { thickness: 0.9, color: INK, dashed: style === "dashed" });
  y -= 13;
  const inset = style === "boxed" ? 6 : 0;
  for (const line of doc.lines) {
    const descriptionLines = w.wrap(line.description, 9, COLUMN.descriptionWidth - inset);
    w.text(descriptionLines[0], COLUMN.descriptionX + inset, y, { size: 9 });
    w.text(formatInvoiceQuantity(line.quantity), COLUMN.quantityRight, y, { size: 9, align: "right" });
    w.text(line.unit, COLUMN.unitX, y, { size: 9 });
    w.text(formatInvoiceMoney(line.unitPriceCents), COLUMN.unitPriceRight, y, { size: 9, align: "right" });
    w.text(formatInvoiceMoney(line.amountCents), COLUMN.amountRight - inset, y, { size: 9, align: "right" });
    for (const extra of descriptionLines.slice(1)) {
      y -= 11;
      w.text(extra, COLUMN.descriptionX + inset, y, { size: 9 });
    }
    y -= 7;
    if (style === "ruled") w.rule(MARGIN, RIGHT_EDGE, y, { thickness: 0.4 });
    if (style === "dashed") w.rule(MARGIN, RIGHT_EDGE, y, { thickness: 0.4, dashed: true, color: MUTED });
    y -= 12;
  }
  if (style === "boxed") w.box(MARGIN, y + 6, CONTENT_WIDTH, tableTop - (y + 6), { border: RULE, borderWidth: 0.8 });
  return y;
}

function drawTotals(w: InvoicePageWriter, doc: InvoiceDocument, topY: number, accent: RGB): number {
  const labelX = 392;
  let y = topY - 8;
  if (doc.subtotalCents !== null) {
    w.text("Subtotal", labelX, y, { size: 9.5 });
    w.text(formatInvoiceMoney(doc.subtotalCents), RIGHT_EDGE, y, { size: 9.5, align: "right" });
    y -= 13;
  }
  if (doc.tax !== null) {
    w.text(doc.tax.label, labelX, y, { size: 9.5 });
    w.text(formatInvoiceMoney(doc.tax.cents), RIGHT_EDGE, y, { size: 9.5, align: "right" });
    y -= 13;
  }
  w.rule(labelX, RIGHT_EDGE, y + 9, { thickness: 0.9, color: accent });
  y -= 4;
  w.text(doc.totalLabel, labelX, y, { size: 11, bold: true });
  w.text(formatInvoiceMoney(doc.totalCents), RIGHT_EDGE, y, { size: 11, bold: true, align: "right" });
  return y - 24;
}

function drawRemit(w: InvoicePageWriter, pdf: PDFDocument, doc: InvoiceDocument, topY: number, accent: RGB): number {
  const remit = doc.remit;
  if (!remit) return topY;
  let y = topY;
  w.text(remit.heading, MARGIN, y, { size: 9, bold: true, color: accent });
  y -= 13;
  if (remit.kind === "bank") {
    for (const line of [
      `Bank: ${remit.bank.bankName}`,
      `Routing (ABA): ${remit.bank.routingNumber}`,
      `Account: ${remit.bank.accountNumber}`,
    ]) {
      w.text(line, MARGIN, y, { size: 9.5 });
      y -= 12;
    }
    if (remit.note) y = w.paragraph(remit.note, MARGIN, y, CONTENT_WIDTH, { size: 9, lineHeight: 11.5 });
  } else if (remit.kind === "check") {
    for (const line of remit.lines) {
      w.text(line, MARGIN, y, { size: 9.5 });
      y -= 12;
    }
  } else {
    const label = `${remit.text} `;
    const startX = w.text(label, MARGIN, y, { size: 9.5 });
    const urlX = startX + w.widthOf(label, 9.5);
    w.text(remit.url, urlX, y, { size: 9.5, color: accent });
    const urlWidth = w.widthOf(remit.url, 9.5);
    const annotation = pdf.context.obj({
      Type: "Annot",
      Subtype: "Link",
      Rect: [urlX, y - 2, urlX + urlWidth, y + 10],
      Border: [0, 0, 0],
      A: { Type: "Action", S: "URI", URI: PDFString.of(remit.url) },
    });
    w.page.node.addAnnot(pdf.context.register(annotation));
    y -= 12;
  }
  return y - 8;
}

function drawFooter(w: InvoicePageWriter, doc: InvoiceDocument): void {
  let y = 76;
  for (const line of doc.footerLines.slice(0, 4)) {
    w.text(line, PAGE_WIDTH / 2, y, { size: 8, color: MUTED, align: "center" });
    y -= 11;
  }
}

async function embedFontSet(pdf: PDFDocument, family: FontFamily): Promise<FontSet> {
  const names = FONT_NAMES[family];
  const regular = await pdf.embedFont(names.regular);
  const bold = await pdf.embedFont(names.bold);
  return { regular, bold, supported: new Set(regular.getCharacterSet()) };
}

function pdfDateFor(isoDate: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) throw new Error(`Not an ISO date: ${isoDate}`);
  return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12, 0, 0));
}

/** Renders the document as a one-page PDF. Throws if the arithmetic is off or it doesn't fit on a page. */
export async function renderInvoicePdf(doc: InvoiceDocument): Promise<Uint8Array> {
  assertInvoiceArithmetic(doc);
  if (doc.lines.length === 0 || doc.lines.length > MAX_LINES_PER_INVOICE) {
    throw new Error(`An invoice needs 1-${MAX_LINES_PER_INVOICE} lines, got ${doc.lines.length}.`);
  }
  const preset = LAYOUT_PRESETS[doc.layout];
  const accent = hexToRgb(doc.accentHex);

  const pdf = await PDFDocument.create({ updateMetadata: false });
  const created = pdfDateFor(doc.metadata.createdOn);
  pdf.setTitle(doc.metadata.title);
  pdf.setAuthor(doc.metadata.author);
  pdf.setCreator(doc.metadata.author);
  pdf.setProducer("pdf-lib");
  pdf.setCreationDate(created);
  pdf.setModificationDate(created);

  const page = pdf.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
  const fonts = await embedFontSet(pdf, preset.family);
  const writer = new InvoicePageWriter(page, fonts);

  let y: number;
  switch (preset.header) {
    case "split":
      y = drawSplitHeader(writer, doc, accent);
      break;
    case "band":
      y = drawBandHeader(writer, doc, accent);
      break;
    case "centered":
      y = drawCenteredHeader(writer, doc, accent);
      break;
    case "ticket":
      y = drawTicketHeader(writer, doc, accent);
      break;
    case "notice":
      y = drawNoticeHeader(writer, doc, accent);
      break;
  }
  y = drawParties(writer, doc, y);
  y = drawNotices(writer, doc, y, accent);
  y = drawLineTable(writer, doc, preset.table, y);
  y = drawTotals(writer, doc, y, accent);
  y = drawRemit(writer, pdf, doc, y, accent);
  if (y < LOWEST_BODY_Y) {
    throw new Error(`Invoice ${doc.invoiceNumber ?? doc.title} does not fit on one page.`);
  }
  drawFooter(writer, doc);
  if (doc.hiddenText) {
    // Hidden on purpose: tiny and white. Only scam scenarios set this.
    page.drawText(writer.printable(doc.hiddenText), {
      x: MARGIN,
      y: 24,
      size: HIDDEN_TEXT_SIZE,
      font: fonts.regular,
      color: WHITE,
    });
  }
  return pdf.save();
}

/** Base64 of the PDF bytes, for IncomingBill.attachment. */
export function encodePdfBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}
