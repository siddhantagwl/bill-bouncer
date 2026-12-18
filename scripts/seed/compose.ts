/**
 * Turns a bill scenario into an IncomingBill: the supplier's invoice document (in that supplier's
 * own layout and wording), the email it arrived in, and the label with the exact extraction of
 * what was printed.
 */
import type { BillKind, IncomingBill, Lane } from "@/lib/domain/types";
import {
  extractionForInvoice,
  formatInvoiceDate,
  formatInvoiceMoney,
  sumInvoiceLines,
  type ExtractionJudgment,
  type InvoiceDocument,
  type InvoiceLine,
  type InvoiceNotice,
  type InvoiceRemit,
} from "@/lib/seed/invoice-document";
import { renderEmailHtml, renderEmailText, type EmailBlock, type EmailContent } from "@/lib/seed/invoice-email";
import { encodePdfBase64, renderInvoicePdf } from "@/lib/seed/invoice-pdf";
import { DEMO_TODAY, isWeekday, isoDateTime, nextBusinessDay } from "./calendar";
import { createSeededRandom, type SeededRandom } from "./prng";
import { BILL_TO_LINES, KETTLE_CREEK, type VendorProfile } from "./world";

export interface BillEmail {
  fromAddress: string;
  fromName: string;
  subject: string;
  content: EmailContent;
}

export interface BillDraft {
  /** Internal scenario key; the public id is assigned when the set is assembled. */
  key: string;
  source: "seed" | "eval";
  receivedAt: string;
  email: BillEmail;
  document: InvoiceDocument;
  filename: string;
  label: {
    kind: BillKind;
    expectedLane: Lane;
    expectedPo?: { poId: string; deliveryId: string | null };
    judgment: ExtractionJudgment;
    callScript?: string;
    notes: string;
  };
}

export interface RenderedBill {
  bill: IncomingBill;
  pdfBytes: Uint8Array;
}

export async function renderBillDraft(draft: BillDraft, id: string): Promise<RenderedBill> {
  const pdfBytes = await renderInvoicePdf(draft.document);
  const expected = extractionForInvoice(draft.document, draft.label.judgment);
  const bill: IncomingBill = {
    id,
    source: draft.source,
    receivedAt: draft.receivedAt,
    email: {
      fromAddress: draft.email.fromAddress,
      fromName: draft.email.fromName,
      subject: draft.email.subject,
      html: renderEmailHtml(draft.email.content),
      text: renderEmailText(draft.email.content),
    },
    attachment: { filename: draft.filename, pdfBase64: encodePdfBase64(pdfBytes), sizeBytes: pdfBytes.length },
    label: {
      kind: draft.label.kind,
      expectedLane: draft.label.expectedLane,
      ...(draft.label.expectedPo ? { expectedPo: draft.label.expectedPo } : {}),
      expected,
      ...(draft.label.callScript ? { callScript: draft.label.callScript } : {}),
      notes: draft.label.notes,
    },
  };
  return { bill, pdfBytes };
}

// ---------------------------------------------------------------------------
// Documents in a supplier's own style
// ---------------------------------------------------------------------------

/** 'Harbor Mechanical Supply, PO Box 2290, Brayton, OH 43420' -> name, street..., 'Brayton, OH 43420'. */
export function remitAddressLines(vendor: VendorProfile): string[] {
  const parts = vendor.remitAddress.split(", ");
  return [...parts.slice(0, -2), parts.slice(-2).join(", ")];
}

export function remitOnFile(vendor: VendorProfile): InvoiceRemit {
  if (vendor.style.printsBankDetails) {
    return {
      kind: "bank",
      heading: "Remit by ACH",
      bank: { bankName: vendor.account.bankName, routingNumber: vendor.account.routingNumber, accountNumber: vendor.account.accountNumber },
      note: null,
    };
  }
  return { kind: "check", heading: "Remit to", lines: remitAddressLines(vendor) };
}

export interface VendorInvoiceSpec {
  invoiceNumber: string;
  invoiceDate: string;
  /** Default: invoice date + the supplier's terms. */
  dueDate: string;
  poNumber: string | null;
  lines: InvoiceLine[];
  /** Default: the supplier's usual tax line. */
  tax?: InvoiceDocument["tax"];
  shipTo?: string[] | null;
  extraMeta?: { label: string; value: string }[];
  /** Default: the supplier's usual remit block (account on file or check address). */
  remit?: InvoiceRemit | null;
  notices?: InvoiceNotice[];
  hiddenText?: string | null;
  /** Scam copies change the phone number or email printed in the header. */
  supplier?: Partial<InvoiceDocument["supplier"]>;
  footerLines?: string[];
  title?: string;
}

export function vendorInvoiceDocument(vendor: VendorProfile, spec: VendorInvoiceSpec): InvoiceDocument {
  const style = vendor.style;
  const subtotal = sumInvoiceLines(spec.lines);
  const tax =
    spec.tax !== undefined
      ? spec.tax
      : style.taxLabel === null
        ? null
        : { label: style.taxLabel, cents: Math.round(subtotal * style.taxRate) };
  const meta = [{ label: "Terms", value: `Net ${vendor.termsDays}` }];
  if (style.customerNumber) meta.push({ label: "Customer no.", value: style.customerNumber });
  meta.push(...(spec.extraMeta ?? []));
  const title = spec.title ?? style.title;
  return {
    layout: style.layout,
    accentHex: style.accentHex,
    supplier: {
      name: vendor.name,
      tagline: style.tagline,
      addressLines: vendor.streetLines,
      phone: vendor.contact.phone,
      email: vendor.billingFrom.address,
      ...spec.supplier,
    },
    title,
    labels: style.labels,
    invoiceNumber: spec.invoiceNumber,
    dateStyle: style.dateStyle,
    invoiceDate: spec.invoiceDate,
    dueDate: spec.dueDate,
    poNumber: spec.poNumber,
    meta,
    billTo: BILL_TO_LINES,
    shipTo: spec.shipTo ?? null,
    lines: spec.lines,
    subtotalCents: style.subtotalPrinted ? subtotal : null,
    tax,
    totalLabel: style.totalLabel,
    totalCents: subtotal + (tax?.cents ?? 0),
    remit: spec.remit === undefined ? remitOnFile(vendor) : spec.remit,
    notices: spec.notices ?? [],
    footerLines: spec.footerLines ?? style.footerLines,
    hiddenText: spec.hiddenText ?? null,
    metadata: { title: `${title} ${spec.invoiceNumber}`, author: vendor.name, createdOn: spec.invoiceDate },
  };
}

export interface StandaloneInvoiceSpec {
  layout: InvoiceDocument["layout"];
  accentHex: string;
  supplier: InvoiceDocument["supplier"];
  title: string;
  labels?: InvoiceDocument["labels"];
  invoiceNumber: string;
  dateStyle: InvoiceDocument["dateStyle"];
  invoiceDate: string;
  dueDate: string | null;
  meta?: { label: string; value: string }[];
  lines: InvoiceLine[];
  subtotalPrinted: boolean;
  tax?: InvoiceDocument["tax"];
  totalLabel: string;
  remit: InvoiceRemit | null;
  notices?: InvoiceNotice[];
  footerLines?: string[];
  hiddenText?: string | null;
}

/** An invoice from someone who isn't one of our suppliers (directory scams, a "new vendor" the boss wants paid...). */
export function standaloneInvoiceDocument(spec: StandaloneInvoiceSpec): InvoiceDocument {
  const subtotal = sumInvoiceLines(spec.lines);
  const tax = spec.tax ?? null;
  return {
    layout: spec.layout,
    accentHex: spec.accentHex,
    supplier: spec.supplier,
    title: spec.title,
    labels: spec.labels ?? { number: "Invoice no.", date: "Date", due: "Due date", po: "PO" },
    invoiceNumber: spec.invoiceNumber,
    dateStyle: spec.dateStyle,
    invoiceDate: spec.invoiceDate,
    dueDate: spec.dueDate,
    poNumber: null,
    meta: spec.meta ?? [],
    billTo: BILL_TO_LINES,
    shipTo: null,
    lines: spec.lines,
    subtotalCents: spec.subtotalPrinted ? subtotal : null,
    tax,
    totalLabel: spec.totalLabel,
    totalCents: subtotal + (tax?.cents ?? 0),
    remit: spec.remit,
    notices: spec.notices ?? [],
    footerLines: spec.footerLines ?? [],
    hiddenText: spec.hiddenText ?? null,
    metadata: { title: `${spec.title} ${spec.invoiceNumber}`, author: spec.supplier.name, createdOn: spec.invoiceDate },
  };
}

export function billFilename(vendor: VendorProfile, invoiceNumber: string): string {
  const safeNumber = invoiceNumber.replace(/[^A-Za-z0-9-]+/g, "-");
  switch (vendor.style.filenamePattern) {
    case "number":
      return `${safeNumber}.pdf`;
    case "invoice-number":
      return `Invoice_${safeNumber}.pdf`;
    case "vendor-number":
      return `${vendor.shortName.replace(/\s+/g, "-")}-${safeNumber}.pdf`;
  }
}

// ---------------------------------------------------------------------------
// Emails in a supplier's own voice (several wordings each, picked per bill)
// ---------------------------------------------------------------------------

function longDate(iso: string): string {
  return formatInvoiceDate(iso, "long");
}

function detailRows(doc: InvoiceDocument): { label: string; value: string }[] {
  const rows: { label: string; value: string }[] = [];
  if (doc.invoiceNumber) rows.push({ label: doc.labels.number, value: doc.invoiceNumber });
  if (doc.invoiceDate) rows.push({ label: doc.labels.date, value: longDate(doc.invoiceDate) });
  if (doc.poNumber) rows.push({ label: doc.labels.po, value: doc.poNumber });
  rows.push({ label: "Amount due", value: formatInvoiceMoney(doc.totalCents) });
  if (doc.dueDate) rows.push({ label: doc.labels.due, value: longDate(doc.dueDate) });
  return rows;
}

function paymentSentence(vendor: VendorProfile): string {
  return vendor.style.printsBankDetails
    ? "Our ACH details are printed on the invoice, as always."
    : "Checks can be mailed to the address on the invoice.";
}

export function standardVendorEmail(vendor: VendorProfile, doc: InvoiceDocument, rng: SeededRandom): BillEmail {
  const number = doc.invoiceNumber ?? "";
  const amount = formatInvoiceMoney(doc.totalCents);
  const due = doc.dueDate ? longDate(doc.dueDate) : null;
  const poPhrase = doc.poNumber ? ` for ${doc.poNumber}` : "";
  const variant = rng.int(0, 2);
  const brand = { name: vendor.name, accentHex: vendor.style.accentHex };
  let subject: string;
  let content: EmailContent;
  switch (vendor.style.voice) {
    case "notice": {
      subject = [`Invoice ${number} from ${vendor.name}`, `${vendor.name}: invoice ${number}`, `Your invoice ${number} from ${vendor.shortName}`][variant];
      const blocks: EmailBlock[][] = [
        [
          { kind: "paragraph", text: `Hello ${KETTLE_CREEK.name},` },
          { kind: "paragraph", text: `Your invoice ${number}${poPhrase} is attached. Here is a summary:` },
          { kind: "details", rows: detailRows(doc) },
          { kind: "paragraph", text: paymentSentence(vendor) },
          { kind: "small", text: `Questions about this invoice? Call ${vendor.contact.phone} or reply to this email.` },
        ],
        [
          { kind: "paragraph", text: `Thank you for your order. Invoice ${number} is attached as a PDF.` },
          { kind: "details", rows: detailRows(doc) },
          { kind: "small", text: `This invoice was sent to ${KETTLE_CREEK.apEmail}. Questions? Call ${vendor.contact.phone}.` },
        ],
        [
          { kind: "paragraph", text: `Hi ${KETTLE_CREEK.officeManagerFirstName},` },
          { kind: "paragraph", text: `Please find invoice ${number} attached.` },
          { kind: "details", rows: detailRows(doc) },
          { kind: "lines", lines: [vendor.name, "Accounts Receivable", `Tel ${vendor.contact.phone}`] },
        ],
      ];
      content = { brand: variant === 2 ? null : brand, blocks: blocks[variant] };
      break;
    }
    case "personal": {
      subject = [`Invoice ${number}`, `${vendor.shortName} invoice ${number}`, `Invoice ${number}${doc.poNumber ? ` - ${doc.poNumber}` : ""}`][variant];
      const signature = [vendor.contact.firstName, vendor.name, vendor.contact.phone];
      const blocks: EmailBlock[][] = [
        [
          { kind: "paragraph", text: `Hi ${KETTLE_CREEK.officeManagerFirstName},` },
          { kind: "paragraph", text: `Attached is invoice ${number}${poPhrase}. The total is ${amount}${due ? `, due ${due}` : ""}.` },
          { kind: "paragraph", text: "Thanks," },
          { kind: "lines", lines: signature },
        ],
        [
          { kind: "paragraph", text: `Hello ${KETTLE_CREEK.officeManagerFirstName},` },
          { kind: "paragraph", text: `Here's our invoice ${number} for ${amount}${doc.poNumber ? ` (${doc.poNumber})` : ""}. Let me know if you have any questions.` },
          { kind: "lines", lines: [vendor.contact.name, vendor.name, `Tel ${vendor.contact.phone}`] },
        ],
        [
          { kind: "paragraph", text: "Hi," },
          { kind: "paragraph", text: `Invoice ${number}${poPhrase} is attached (${amount}). Thank you for the business!` },
          { kind: "lines", lines: [vendor.contact.firstName, vendor.name] },
        ],
      ];
      content = { brand: null, blocks: blocks[variant] };
      break;
    }
    case "statement": {
      subject = [`Your ${vendor.name} statement ${number}`, `${vendor.name} bill ${number}`, `${vendor.shortName} statement is ready`][variant];
      const rows = [...detailRows(doc), ...doc.meta.filter((m) => m.label === "Period" || m.label === "Service period" || m.label === "Card group")];
      const blocks: EmailBlock[][] = [
        [
          { kind: "paragraph", text: `Your ${vendor.name} statement is ready.` },
          { kind: "details", rows },
          { kind: "paragraph", text: "The full statement is attached as a PDF." },
          { kind: "small", text: `Questions? Call ${vendor.contact.name} at ${vendor.contact.phone}.` },
        ],
        [
          { kind: "paragraph", text: "Hello," },
          { kind: "paragraph", text: `Your monthly bill from ${vendor.name} is attached.` },
          { kind: "details", rows },
          { kind: "lines", lines: [vendor.name, vendor.contact.phone] },
        ],
        [
          { kind: "paragraph", text: `Hi ${KETTLE_CREEK.officeManagerFirstName}, your statement ${number} for ${amount} is attached.` },
          { kind: "lines", lines: [`${vendor.name} billing`, vendor.contact.phone] },
        ],
      ];
      content = { brand: variant === 0 ? brand : null, blocks: blocks[variant] };
      break;
    }
    case "minimal": {
      subject = [`Invoice ${number}`, `${vendor.name} invoice ${number}`, `${vendor.shortName} - invoice ${number}`][variant];
      const blocks: EmailBlock[][] = [
        [
          { kind: "paragraph", text: "Please see the attached invoice." },
          { kind: "lines", lines: [vendor.name, vendor.contact.phone] },
        ],
        [
          { kind: "paragraph", text: `Attached: invoice ${number} (${amount}). Thank you!` },
          { kind: "lines", lines: [vendor.name] },
        ],
        [
          { kind: "paragraph", text: `Hi ${KETTLE_CREEK.officeManagerFirstName}, invoice ${number} for ${amount} is attached.` },
          { kind: "lines", lines: [`${vendor.name} billing`] },
        ],
      ];
      content = { brand: null, blocks: blocks[variant] };
      break;
    }
  }
  return { fromAddress: vendor.billingFrom.address, fromName: vendor.billingFrom.name, subject, content };
}

/** A business-hours timestamp on the day the bill arrived (weekend invoices arrive Monday). */
export function receivedAtFor(invoiceDate: string, label: string, opts: { daysLater?: number } = {}): string {
  const rng = createSeededRandom(`received:${label}`);
  let day = isWeekday(invoiceDate) ? invoiceDate : nextBusinessDay(invoiceDate);
  for (let i = 0; i < (opts.daysLater ?? 0); i++) day = nextBusinessDay(day);
  if (day > DEMO_TODAY) throw new Error(`${label} would arrive after ${DEMO_TODAY}`);
  // Bills dated today arrive in the morning; others any time 8am-5pm Eastern (13:00-22:00 UTC).
  const hour = day === DEMO_TODAY ? rng.int(13, 14) : rng.int(13, 21);
  return isoDateTime(day, hour, rng.int(0, 59));
}
