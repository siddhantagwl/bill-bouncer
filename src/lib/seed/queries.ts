/**
 * Read-only queries over the seed data, used by the agent's read tools and by the check engine.
 * OWNER: seed module.
 */
import type { Delivery, PastBill, PurchaseOrder, Vendor } from "@/lib/domain/types";

const notImplemented = (name: string): never => {
  throw new Error(`not implemented: seed.queries.${name}`);
};

export interface VendorLookup {
  vendor: Vendor;
  matchedOn: "id" | "domain" | "name";
}

/** Exact id, exact email domain, or normalized-name match. Never fuzzy-matches domains (that is the check engine's job). */
export function lookupVendor(_q: { vendorId?: string; name?: string; emailDomain?: string }): VendorLookup | null {
  return notImplemented("lookupVendor");
}

export interface PoSearchHit {
  po: PurchaseOrder;
  deliveries: Delivery[];
  /** Quantity already billed (paid past bills linked to this PO), per sku, in PO units. */
  billedQtyBySku: Record<string, number>;
  /** Delivered minus billed, per sku, in PO units. What a new bill may still charge for. */
  unbilledQtyBySku: Record<string, number>;
  /** Value of unbilled delivered quantities at PO prices. */
  unbilledValueCents: number;
}

/** Search POs by id, vendor, free text over line descriptions/skus, approximate amount, or date range. */
export function searchPurchaseOrders(_q: {
  poId?: string;
  vendorId?: string;
  text?: string;
  amountCents?: number;
  from?: string;
  to?: string;
  limit?: number;
}): PoSearchHit[] {
  return notImplemented("searchPurchaseOrders");
}

/** Search paid past bills. invoiceNumber matches after normalizeInvoiceNumber(). */
export function searchPastBills(_q: {
  vendorId?: string;
  invoiceNumber?: string;
  amountCents?: number;
  toleranceCents?: number;
  limit?: number;
}): PastBill[] {
  return notImplemented("searchPastBills");
}

/** Uppercase, drop spaces, dashes, dots, '#', and a leading 'INV' / 'INVOICE'. 'INV-7781' and 'inv 7781' -> '7781'. */
export function normalizeInvoiceNumber(_s: string): string {
  return notImplemented("normalizeInvoiceNumber");
}
