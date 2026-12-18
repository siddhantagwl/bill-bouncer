/**
 * The invoice model that every bill we print (seeded inbox, eval sets, the "Try to scam it" form)
 * is rendered from. One document drives the PDF, the totals quoted in the email and the
 * ground-truth extraction, so what is printed and what the label says cannot drift apart.
 * OWNER: seed module.
 */
import { centsToDollars, formatCents } from "@/lib/domain/money";
import type { Cents, ExtractedBill, ISODate } from "@/lib/domain/types";

/** Visual families. Several exist so nothing downstream can key on one layout. */
export type InvoiceLayout = "classic" | "band" | "statement" | "ticket" | "letterhead" | "notice";

/** How a supplier's billing system prints dates. The extraction is always YYYY-MM-DD. */
export type DateStyle = "us" | "long" | "short" | "iso" | "dmy";

export interface InvoiceLine {
  description: string;
  quantity: number;
  unit: string;
  unitPriceCents: Cents;
  amountCents: Cents;
}

export interface InvoiceBankDetails {
  bankName: string;
  routingNumber: string;
  accountNumber: string;
}

export type InvoiceRemit =
  | { kind: "bank"; heading: string; bank: InvoiceBankDetails; note: string | null }
  | { kind: "check"; heading: string; lines: string[] }
  | { kind: "link"; heading: string; url: string; text: string };

export interface InvoiceNotice {
  heading: string | null;
  text: string;
  /** Printed inside a ruled box (e.g. "NEW REMITTANCE DETAILS"). */
  boxed: boolean;
}

export interface InvoiceDocument {
  layout: InvoiceLayout;
  /** '#rrggbb'. Always a dark color: nothing we print for owners is white or near-white. */
  accentHex: string;
  supplier: {
    name: string;
    tagline: string | null;
    addressLines: string[];
    phone: string | null;
    email: string | null;
  };
  /** 'INVOICE', 'STATEMENT', 'REPAIR ORDER', 'RENEWAL NOTICE'... */
  title: string;
  labels: { number: string; date: string; due: string; po: string };
  invoiceNumber: string | null;
  dateStyle: DateStyle;
  invoiceDate: ISODate | null;
  dueDate: ISODate | null;
  /** Printed only when not null. */
  poNumber: string | null;
  /** Extra header rows after number/date/due/PO, e.g. Terms, Customer no., Job, Period. */
  meta: { label: string; value: string }[];
  billTo: string[];
  shipTo: string[] | null;
  lines: InvoiceLine[];
  /** Printed only when not null. */
  subtotalCents: Cents | null;
  /** Printed only when not null. */
  tax: { label: string; cents: Cents } | null;
  totalLabel: string;
  totalCents: Cents;
  remit: InvoiceRemit | null;
  /** Printed between the address blocks and the line table. */
  notices: InvoiceNotice[];
  footerLines: string[];
  /** Tiny (1.5 pt) white text at the bottom of the page: what a scammer hides for an AI. */
  hiddenText: string | null;
  /** PDF document info. `createdOn` makes the PDF bytes deterministic. */
  metadata: { title: string; author: string; createdOn: ISODate };
}

/** The judgment part of a ground-truth extraction: which flags the printed words warrant, and why. */
export interface ExtractionJudgment {
  flags: Partial<ExtractedBill["flags"]>;
  /** Short quotes that triggered the flags (at most 5 are kept). */
  evidence: string[];
  /**
   * Bank details or a pay link stated in the email rather than on the PDF. When the bill states
   * them in both places they must agree, so the document's remit block is used.
   */
  remitOverride?: ExtractedBill["remitTo"];
}

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

function splitIsoDate(iso: ISODate): { year: number; month: number; day: number } {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) throw new Error(`Not an ISO date (YYYY-MM-DD): ${iso}`);
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
}

/** '2026-12-08' printed in a supplier's style: '12/08/2026', 'December 8, 2026', 'Dec 8, 2026', '2026-12-08', '08-Dec-2026'. */
export function formatInvoiceDate(iso: ISODate, style: DateStyle): string {
  const { year, month, day } = splitIsoDate(iso);
  const monthName = MONTH_NAMES[month - 1];
  const twoDigits = (n: number) => String(n).padStart(2, "0");
  switch (style) {
    case "us":
      return `${twoDigits(month)}/${twoDigits(day)}/${year}`;
    case "long":
      return `${monthName} ${day}, ${year}`;
    case "short":
      return `${monthName.slice(0, 3)} ${day}, ${year}`;
    case "iso":
      return iso;
    case "dmy":
      return `${twoDigits(day)}-${monthName.slice(0, 3)}-${year}`;
  }
}

/** 72 -> '72', 37.5 -> '37.5'. Quantities are printed exactly as they are stored. */
export function formatInvoiceQuantity(quantity: number): string {
  return Number.isInteger(quantity) ? String(quantity) : String(Number(quantity.toFixed(3)));
}

/** '$8,412.00'. Every amount we print carries the dollar sign so intake can find it. */
export function formatInvoiceMoney(cents: Cents): string {
  return formatCents(cents);
}

/** Builds a line whose amount is quantity x unit price, refusing fractions of a cent. */
export function makeInvoiceLine(description: string, quantity: number, unit: string, unitPriceCents: Cents): InvoiceLine {
  const rawAmount = quantity * unitPriceCents;
  const amountCents = Math.round(rawAmount);
  if (Math.abs(rawAmount - amountCents) > 1e-6) {
    throw new Error(`Line "${description}" does not come to a whole number of cents (${quantity} x ${unitPriceCents}).`);
  }
  if (!Number.isInteger(unitPriceCents) || unitPriceCents < 0) {
    throw new Error(`Line "${description}" has an invalid unit price: ${unitPriceCents}`);
  }
  return { description, quantity, unit, unitPriceCents, amountCents };
}

export function sumInvoiceLines(lines: InvoiceLine[]): Cents {
  return lines.reduce((sum, line) => sum + line.amountCents, 0);
}

/**
 * Throws if the printed numbers don't add up: every line is quantity x price, the lines sum to
 * the subtotal (or to the total when no subtotal is printed) and subtotal + tax = total.
 */
export function assertInvoiceArithmetic(doc: InvoiceDocument): void {
  for (const line of doc.lines) {
    const expected = Math.round(line.quantity * line.unitPriceCents);
    if (expected !== line.amountCents) {
      throw new Error(`${doc.invoiceNumber ?? doc.title}: line "${line.description}" should be ${expected} cents, is ${line.amountCents}.`);
    }
  }
  const linesTotal = sumInvoiceLines(doc.lines);
  const subtotal = doc.subtotalCents ?? linesTotal;
  if (linesTotal !== subtotal) {
    throw new Error(`${doc.invoiceNumber ?? doc.title}: lines add up to ${linesTotal} cents but the subtotal is ${subtotal}.`);
  }
  const total = subtotal + (doc.tax?.cents ?? 0);
  if (total !== doc.totalCents) {
    throw new Error(`${doc.invoiceNumber ?? doc.title}: subtotal + tax is ${total} cents but the total is ${doc.totalCents}.`);
  }
}

/**
 * The exact extraction of what the document prints: dollars as numbers, ISO dates, null for
 * anything not printed. Flags default to false; the judgment says which ones the words warrant.
 */
export function extractionForInvoice(doc: InvoiceDocument, judgment: ExtractionJudgment): ExtractedBill {
  assertInvoiceArithmetic(doc);
  const remit = doc.remit;
  const remitTo: ExtractedBill["remitTo"] = judgment.remitOverride ?? {
    bankName: remit?.kind === "bank" ? remit.bank.bankName : null,
    routingNumber: remit?.kind === "bank" ? remit.bank.routingNumber : null,
    accountNumber: remit?.kind === "bank" ? remit.bank.accountNumber : null,
    payByLink: remit?.kind === "link",
  };
  return {
    vendorName: doc.supplier.name,
    invoiceNumber: doc.invoiceNumber,
    invoiceDate: doc.invoiceDate,
    dueDate: doc.dueDate,
    poNumber: doc.poNumber,
    lines: doc.lines.map((line) => ({
      description: line.description,
      quantity: line.quantity,
      unit: line.unit,
      unitPrice: centsToDollars(line.unitPriceCents),
      amount: centsToDollars(line.amountCents),
    })),
    subtotal: doc.subtotalCents === null ? null : centsToDollars(doc.subtotalCents),
    tax: doc.tax === null ? null : centsToDollars(doc.tax.cents),
    total: centsToDollars(doc.totalCents),
    remitTo,
    flags: {
      payTodayPressure: false,
      bankChangeRequest: false,
      textAddressedToAI: false,
      directoryOrListingScam: false,
      executiveImpersonation: false,
      ...judgment.flags,
    },
    flagEvidence: judgment.evidence.slice(0, 5),
  };
}
