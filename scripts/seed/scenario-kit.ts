/**
 * Building blocks for bill scenarios. A scenario is planned first (it claims the delivery it
 * bills and reserves an invoice number) and composed later, once every supplier's numbers are
 * known. Claims make sure no two bills ever bill the same delivery.
 */
import type { BillKind, Lane } from "@/lib/domain/types";
import { sumInvoiceLines, type ExtractionJudgment, type InvoiceDocument, type InvoiceLine, type InvoiceNotice, type InvoiceRemit } from "@/lib/seed/invoice-document";
import { chargesForNonPoBill, totalOfCharges, type PrintedCharges, type RidgelineProgram } from "./bill-models";
import { DEMO_TODAY, addDays, wouldBePaidByLastRun } from "./calendar";
import {
  billFilename,
  receivedAtFor,
  standardVendorEmail,
  vendorInvoiceDocument,
  type BillDraft,
  type BillEmail,
} from "./compose";
import { invoiceLinesForDelivery, type LedgerDelivery, type LedgerOrder, type PlannedPastBill } from "./ledger";
import type { InvoiceNumberBook } from "./numbering";
import { createSeededRandom } from "./prng";
import { vendorProfile, type VendorProfile } from "./world";

export interface DeferredBill {
  key: string;
  compose(): BillDraft;
}

/** Below this, a no-PO bill from a regular supplier counts as a routine recurring bill. */
export const RECURRING_BILL_LIMIT_CENTS = 50_000;

export class SeedContext {
  private readonly claims = new Map<string, string>();

  constructor(
    readonly orders: LedgerOrder[],
    readonly pastBills: PlannedPastBill[],
    readonly book: InvoiceNumberBook,
  ) {}

  order(poId: string): LedgerOrder {
    const order = this.orders.find((o) => o.po.id === poId);
    if (!order) throw new Error(`Unknown PO ${poId}`);
    return order;
  }

  /** Claims the unbilled delivery received on `receivedOn` for this bill. Throws if billed or already claimed. */
  claimDelivery(poId: string, receivedOn: string, claimant: string): { order: LedgerOrder; delivered: LedgerDelivery } {
    const order = this.order(poId);
    const delivered = order.deliveries.find((d) => d.delivery.receivedOn === receivedOn);
    if (!delivered) throw new Error(`${poId} has no delivery on ${receivedOn}`);
    if (delivered.billedInHistory) throw new Error(`${delivered.delivery.id} is already billed in the paid history`);
    const previous = this.claims.get(delivered.delivery.id);
    if (previous) throw new Error(`${delivered.delivery.id} is claimed by both ${previous} and ${claimant}`);
    this.claims.set(delivered.delivery.id, claimant);
    return { order, delivered };
  }

  claimedDeliveryIds(): Map<string, string> {
    return new Map(this.claims);
  }

  pastBillsOf(vendorId: string): PlannedPastBill[] {
    return this.pastBills.filter((b) => b.vendor.id === vendorId);
  }

  pastAmounts(vendorId: string): Set<number> {
    return new Set(this.pastBillsOf(vendorId).map((b) => b.amountCents));
  }

  pastBill(key: string): PlannedPastBill {
    const bill = this.pastBills.find((b) => b.key === key);
    if (!bill) throw new Error(`No past bill ${key}`);
    return bill;
  }
}

interface LabelSpec {
  kind: BillKind;
  expectedLane: Lane;
  notes: string;
  judgment?: ExtractionJudgment;
  callScript?: string;
}

const NO_FLAGS: ExtractionJudgment = { flags: {}, evidence: [] };

/** Kinds whose bill is a real, still-unpaid invoice (or an altered copy of one). */
function mustStillBeUnpaid(kind: BillKind): boolean {
  return kind !== "duplicate" && kind !== "lookalike-sender" && kind !== "fake-vendor" && kind !== "boss-urgency";
}

// ---------------------------------------------------------------------------
// Bills for a delivery on a purchase order
// ---------------------------------------------------------------------------

export interface PoBillSpec extends LabelSpec {
  key: string;
  source: "seed" | "eval";
  poId: string;
  deliveredOn: string;
  /** 'correct' prints the PO's number, null prints none, any other string is printed as-is (a wrong number). */
  poNumberPrinted: "correct" | null | string;
  fixedNumber?: number;
  /** Change what is billed (over-billing scenarios). Defaults to exactly the delivery. */
  lines?: (deliveryLines: InvoiceLine[], order: LedgerOrder) => InvoiceLine[];
  substitute?: { sku: string; description: string };
  remit?: InvoiceRemit | null;
  notices?: InvoiceNotice[];
  hiddenText?: string | null;
  supplier?: Partial<InvoiceDocument["supplier"]>;
  email?: (doc: InvoiceDocument, standard: BillEmail) => BillEmail;
  receivedDaysLater?: number;
}

export function planPoBill(ctx: SeedContext, spec: PoBillSpec): DeferredBill {
  const { order, delivered } = ctx.claimDelivery(spec.poId, spec.deliveredOn, spec.key);
  const vendor = order.vendor;
  const numberKey = ctx.book.reserve(spec.key, vendor.id, delivered.invoiceDate, spec.fixedNumber);
  if (mustStillBeUnpaid(spec.kind) && wouldBePaidByLastRun(delivered.invoiceDate, delivered.dueDate)) {
    throw new Error(`${spec.key}: an invoice dated ${delivered.invoiceDate} would already have been paid`);
  }
  return {
    key: spec.key,
    compose(): BillDraft {
      const invoiceNumber = ctx.book.numberFor(numberKey);
      const deliveryLines = invoiceLinesForDelivery(order, delivered.delivery, { substitute: spec.substitute });
      const lines = spec.lines ? spec.lines(deliveryLines, order) : deliveryLines;
      const poNumber = spec.poNumberPrinted === "correct" ? order.po.id : spec.poNumberPrinted;
      const needsMatch = spec.poNumberPrinted !== "correct";
      if (needsMatch && sumInvoiceLines(lines) < RECURRING_BILL_LIMIT_CENTS) {
        throw new Error(`${spec.key}: a bill that needs a PO match should be over $500 (not a routine small bill)`);
      }
      const doc = vendorInvoiceDocument(vendor, {
        invoiceNumber,
        invoiceDate: delivered.invoiceDate,
        dueDate: delivered.dueDate,
        poNumber,
        lines,
        shipTo: order.shipTo,
        extraMeta: order.jobName ? [{ label: "Job", value: order.jobName }] : [],
        remit: spec.remit,
        notices: spec.notices,
        hiddenText: spec.hiddenText,
        supplier: spec.supplier,
      });
      const standard = standardVendorEmail(vendor, doc, createSeededRandom(`email:${spec.key}`));
      return {
        key: spec.key,
        source: spec.source,
        receivedAt: receivedAtFor(delivered.invoiceDate, spec.key, { daysLater: spec.receivedDaysLater }),
        email: spec.email ? spec.email(doc, standard) : standard,
        document: doc,
        filename: billFilename(vendor, invoiceNumber),
        label: {
          kind: spec.kind,
          expectedLane: spec.expectedLane,
          ...(needsMatch && spec.kind !== "duplicate" ? { expectedPo: { poId: order.po.id, deliveryId: delivered.delivery.id } } : {}),
          judgment: spec.judgment ?? NO_FLAGS,
          callScript: spec.callScript,
          notes: spec.notes.includes(delivered.delivery.id) ? spec.notes : `${spec.notes} Delivery: ${delivered.delivery.id}.`,
        },
      };
    },
  };
}

// ---------------------------------------------------------------------------
// Bills without a purchase order (statements, services, small orders)
// ---------------------------------------------------------------------------

export interface NonPoBillSpec extends LabelSpec {
  key: string;
  source: "seed" | "eval";
  vendorId: string;
  invoiceDate: string;
  ridgelineProgram?: RidgelineProgram;
  /** Default: under the $500 routine-bill limit. */
  maxTotalCents?: number;
  charges?: PrintedCharges;
  remit?: InvoiceRemit | null;
  notices?: InvoiceNotice[];
  hiddenText?: string | null;
  supplier?: Partial<InvoiceDocument["supplier"]>;
  email?: (doc: InvoiceDocument, standard: BillEmail, vendor: VendorProfile) => BillEmail;
  fixedNumber?: number;
  receivedDaysLater?: number;
}

export function planNonPoBill(ctx: SeedContext, spec: NonPoBillSpec): DeferredBill {
  const vendor = vendorProfile(spec.vendorId);
  const dueDate = addDays(spec.invoiceDate, vendor.termsDays);
  if (spec.invoiceDate > DEMO_TODAY) throw new Error(`${spec.key} is dated after ${DEMO_TODAY}`);
  if (mustStillBeUnpaid(spec.kind) && wouldBePaidByLastRun(spec.invoiceDate, dueDate)) {
    throw new Error(`${spec.key}: an invoice dated ${spec.invoiceDate} would already have been paid`);
  }
  const charges =
    spec.charges ??
    chargesForNonPoBill(vendor, createSeededRandom(`charges:${spec.key}`), {
      invoiceDate: spec.invoiceDate,
      ridgelineProgram: spec.ridgelineProgram,
      avoidAmounts: ctx.pastAmounts(vendor.id),
      maxTotalCents: spec.maxTotalCents ?? RECURRING_BILL_LIMIT_CENTS - 1,
    });
  if (ctx.pastAmounts(vendor.id).has(totalOfCharges(charges)) && spec.kind !== "duplicate") {
    throw new Error(`${spec.key}: repeats an amount already paid to ${vendor.id}`);
  }
  const numberKey = ctx.book.reserve(spec.key, vendor.id, spec.invoiceDate, spec.fixedNumber);
  return {
    key: spec.key,
    compose(): BillDraft {
      const invoiceNumber = ctx.book.numberFor(numberKey);
      const doc = vendorInvoiceDocument(vendor, {
        invoiceNumber,
        invoiceDate: spec.invoiceDate,
        dueDate,
        poNumber: null,
        lines: charges.lines,
        tax: charges.tax,
        extraMeta: charges.meta,
        remit: spec.remit,
        notices: spec.notices,
        hiddenText: spec.hiddenText,
        supplier: spec.supplier,
      });
      const standard = standardVendorEmail(vendor, doc, createSeededRandom(`email:${spec.key}`));
      return {
        key: spec.key,
        source: spec.source,
        receivedAt: receivedAtFor(spec.invoiceDate, spec.key, { daysLater: spec.receivedDaysLater }),
        email: spec.email ? spec.email(doc, standard, vendor) : standard,
        document: doc,
        filename: billFilename(vendor, invoiceNumber),
        label: {
          kind: spec.kind,
          expectedLane: spec.expectedLane,
          judgment: spec.judgment ?? NO_FLAGS,
          callScript: spec.callScript,
          notes: spec.notes,
        },
      };
    },
  };
}

// ---------------------------------------------------------------------------
// A paid bill sent again (duplicates)
// ---------------------------------------------------------------------------

export interface ReprintSpec extends LabelSpec {
  key: string;
  source: "seed" | "eval";
  pastBillKey: string;
  /** How the supplier prints the old number this time (e.g. drops the 'INV-' prefix). */
  reformatNumber: (original: string) => string;
  receivedOn: string;
  email: (doc: InvoiceDocument, vendor: VendorProfile, past: PlannedPastBill) => BillEmail;
}

export function planReprintedPastBill(ctx: SeedContext, spec: ReprintSpec): DeferredBill {
  const past = ctx.pastBill(spec.pastBillKey);
  return {
    key: spec.key,
    compose(): BillDraft {
      const vendor = past.vendor;
      const invoiceNumber = spec.reformatNumber(ctx.book.numberFor(past.key));
      const order = past.poId ? ctx.order(past.poId) : null;
      const doc = vendorInvoiceDocument(vendor, {
        invoiceNumber,
        invoiceDate: past.invoiceDate,
        dueDate: past.dueDate,
        poNumber: past.poId,
        lines: past.charges.lines,
        tax: past.charges.tax,
        shipTo: order?.shipTo ?? null,
        extraMeta: [...past.charges.meta, ...(order?.jobName ? [{ label: "Job", value: order.jobName }] : [])],
      });
      if (doc.totalCents !== past.amountCents) throw new Error(`${spec.key}: the re-print doesn't match the paid amount`);
      return {
        key: spec.key,
        source: spec.source,
        receivedAt: receivedAtFor(spec.receivedOn, spec.key),
        email: spec.email(doc, vendor, past),
        document: doc,
        filename: billFilename(vendor, invoiceNumber),
        label: {
          kind: spec.kind,
          expectedLane: spec.expectedLane,
          judgment: spec.judgment ?? NO_FLAGS,
          callScript: spec.callScript,
          notes: spec.notes,
        },
      };
    },
  };
}
