/**
 * Read-only queries over the seed data, used by the agent's read tools and by the check engine.
 * OWNER: seed module.
 *
 * Indexes (vendors by domain and name, PO billing status, past bills newest first) are built once,
 * on the first query, and reused. All results are the frozen seed records themselves (or frozen
 * summaries of them): read them, don't change them.
 */
import type { Delivery, PastBill, PurchaseOrder, Vendor } from "@/lib/domain/types";
import { getDeliveries, getPastBills, getPurchaseOrders, getVendor, getVendors } from "./index";

export interface VendorLookup {
  vendor: Vendor;
  matchedOn: "id" | "domain" | "name";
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

export const DEFAULT_PO_SEARCH_LIMIT = 5;
export const DEFAULT_PAST_BILL_SEARCH_LIMIT = 10;
/**
 * An amount search keeps POs whose total or unbilled delivered value is within this share of the
 * amount asked about (bills can be partial, a little over, or include freight).
 */
export const PO_AMOUNT_SEARCH_TOLERANCE_PERCENT = 20;

// ---------------------------------------------------------------------------
// Normalizers
// ---------------------------------------------------------------------------

/**
 * The invoice number with its formatting taken out, so a reformatted copy of a paid bill still
 * matches: Unicode-normalized (NFKC), uppercased, every character that isn't a letter or digit
 * dropped (spaces, any kind of dash, '_', '/', ':', '.', '#'), a leading 'INVOICE' / 'INV' and
 * 'NO' / 'NUMBER' label dropped, and leading zeros dropped from each run of digits.
 * 'INV-7781', 'inv 7781', 'INV-07781', 'INV_7781', 'INV/7781', 'Invoice: 7781' and 'INV\u20117781' -> '7781'.
 */
export function normalizeInvoiceNumber(s: string): string {
  return (
    s
      .normalize("NFKC")
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, "")
      .replace(/^(?:INVOICE|INV)/, "")
      // 'Invoice No. 7781' -> 'NO7781' after the step above; the 'NO' is a label, not part of the number.
      .replace(/^(?:NUMBER|NO)(?=\d)/, "")
      // '07781' and '7781' are the same number; 'HM-020931' and 'HM-20931' too.
      .replace(/(^|[A-Z])0+(?=\d)/g, "$1")
  );
}

/** 'Allied Supply Co.' and 'allied supply co' -> 'alliedsupplyco'. '&' counts as 'and'. */
export function normalizeVendorName(name: string): string {
  return name
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]/g, "");
}

/** 'po 1031', 'PO1031', '#1031', '1031' -> 'PO-1031'. Anything else is returned uppercased and trimmed. */
export function normalizePoNumber(s: string): string {
  const compact = s.toUpperCase().replace(/[\s#.:-]/g, "");
  const digits = /^(?:PO|P\/O|PURCHASEORDER)?(\d+)$/.exec(compact);
  return digits ? `PO-${digits[1]}` : s.trim().toUpperCase();
}

// ---------------------------------------------------------------------------
// Indexes (built once)
// ---------------------------------------------------------------------------

interface SeedQueryIndexes {
  vendorsByDomain: Map<string, Vendor>;
  vendorsByName: Map<string, Vendor>;
  /** Newest PO first. */
  poHits: PoSearchHit[];
  /** Lowercased PO id + line skus and descriptions, for text search. */
  poSearchText: Map<string, string>;
  /** Newest paid first. */
  pastBillsNewestFirst: PastBill[];
  pastBillNumbers: Map<string, string>;
}

let cachedIndexes: SeedQueryIndexes | null = null;

function addQty(totals: Record<string, number>, sku: string, qty: number): void {
  totals[sku] = (totals[sku] ?? 0) + qty;
}

function buildPoSearchHit(po: PurchaseOrder, deliveries: Delivery[], linkedPastBills: PastBill[]): PoSearchHit {
  const deliveredQtyBySku: Record<string, number> = {};
  for (const delivery of deliveries) for (const line of delivery.lines) addQty(deliveredQtyBySku, line.sku, line.qtyReceived);

  const billedQtyBySku: Record<string, number> = {};
  for (const bill of linkedPastBills) for (const line of bill.lines ?? []) addQty(billedQtyBySku, line.sku, line.qty);

  const unbilledQtyBySku: Record<string, number> = {};
  let unbilledValueCents = 0;
  for (const line of po.lines) {
    const unbilled = Math.max(0, (deliveredQtyBySku[line.sku] ?? 0) - (billedQtyBySku[line.sku] ?? 0));
    unbilledQtyBySku[line.sku] = unbilled;
    unbilledValueCents += Math.round(unbilled * line.unitPriceCents);
  }
  return Object.freeze({
    po,
    deliveries: Object.freeze(deliveries) as Delivery[],
    billedQtyBySku: Object.freeze(billedQtyBySku),
    unbilledQtyBySku: Object.freeze(unbilledQtyBySku),
    unbilledValueCents,
  });
}

function buildSeedQueryIndexes(): SeedQueryIndexes {
  const vendorsByDomain = new Map<string, Vendor>();
  const vendorsByName = new Map<string, Vendor>();
  for (const vendor of getVendors()) {
    for (const domain of vendor.emailDomains) vendorsByDomain.set(domain.toLowerCase(), vendor);
    vendorsByName.set(normalizeVendorName(vendor.name), vendor);
  }

  const pastBills = getPastBills();
  const pastBillsByPo = new Map<string, PastBill[]>();
  for (const bill of pastBills) {
    if (bill.poId === null) continue;
    const linked = pastBillsByPo.get(bill.poId) ?? [];
    linked.push(bill);
    pastBillsByPo.set(bill.poId, linked);
  }

  const poHits = getPurchaseOrders()
    .sort((a, b) => b.issuedOn.localeCompare(a.issuedOn) || b.id.localeCompare(a.id))
    .map((po) => buildPoSearchHit(po, getDeliveries(po.id), pastBillsByPo.get(po.id) ?? []));
  const poSearchText = new Map(
    poHits.map((hit) => [hit.po.id, [hit.po.id, ...hit.po.lines.flatMap((line) => [line.sku, line.description])].join(" ").toLowerCase()]),
  );

  const pastBillsNewestFirst = pastBills.sort(
    (a, b) => b.paidOn.localeCompare(a.paidOn) || b.invoiceDate.localeCompare(a.invoiceDate) || b.id.localeCompare(a.id),
  );
  const pastBillNumbers = new Map(pastBills.map((bill) => [bill.id, normalizeInvoiceNumber(bill.invoiceNumber)]));

  return { vendorsByDomain, vendorsByName, poHits, poSearchText, pastBillsNewestFirst, pastBillNumbers };
}

function seedQueryIndexes(): SeedQueryIndexes {
  cachedIndexes ??= buildSeedQueryIndexes();
  return cachedIndexes;
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

/** Exact id, exact email domain, or normalized-name match. Never fuzzy-matches domains (that is the check engine's job). */
export function lookupVendor(q: { vendorId?: string; name?: string; emailDomain?: string }): VendorLookup | null {
  const indexes = seedQueryIndexes();
  if (q.vendorId) {
    const vendor = getVendor(q.vendorId.trim());
    if (vendor) return { vendor, matchedOn: "id" };
  }
  if (q.emailDomain) {
    const vendor = indexes.vendorsByDomain.get(q.emailDomain.trim().toLowerCase());
    if (vendor) return { vendor, matchedOn: "domain" };
  }
  if (q.name) {
    const normalized = normalizeVendorName(q.name);
    const vendor = normalized ? indexes.vendorsByName.get(normalized) : undefined;
    if (vendor) return { vendor, matchedOn: "name" };
  }
  return null;
}

function poMatchesText(poId: string, words: string[], indexes: SeedQueryIndexes): boolean {
  const haystack = indexes.poSearchText.get(poId) ?? "";
  return words.every((word) => haystack.includes(word));
}

/** How far a PO is from an amount: the closer of its total and its unbilled delivered value. */
function poAmountDistanceCents(hit: PoSearchHit, amountCents: number): number {
  return Math.min(Math.abs(hit.po.totalCents - amountCents), Math.abs(hit.unbilledValueCents - amountCents));
}

/**
 * Search POs by id, vendor, free text over line descriptions/skus, approximate amount, or date range.
 * Filters combine (AND). `poId` accepts loose forms ('po 1031', '1031'). `text` matches when every
 * word appears in the PO's id, skus or line descriptions. `amountCents` keeps POs whose total or
 * unbilled delivered value is within 20% of it, closest first. `from` / `to` bound the issue date
 * (inclusive). Otherwise newest first. Default limit 5.
 */
export function searchPurchaseOrders(q: {
  poId?: string;
  vendorId?: string;
  text?: string;
  amountCents?: number;
  from?: string;
  to?: string;
  limit?: number;
}): PoSearchHit[] {
  const indexes = seedQueryIndexes();
  const wantedPoId = q.poId ? normalizePoNumber(q.poId) : null;
  const words = (q.text ?? "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length >= 2);
  const amount = q.amountCents;
  const amountTolerance = amount === undefined ? 0 : (Math.abs(amount) * PO_AMOUNT_SEARCH_TOLERANCE_PERCENT) / 100;

  let hits = indexes.poHits.filter((hit) => {
    if (wantedPoId && hit.po.id !== wantedPoId) return false;
    if (q.vendorId && hit.po.vendorId !== q.vendorId) return false;
    if (q.from && hit.po.issuedOn < q.from) return false;
    if (q.to && hit.po.issuedOn > q.to) return false;
    if (words.length > 0 && !poMatchesText(hit.po.id, words, indexes)) return false;
    if (amount !== undefined && poAmountDistanceCents(hit, amount) > amountTolerance) return false;
    return true;
  });
  if (amount !== undefined) {
    // Stable sort: equally close POs stay newest first.
    hits = [...hits].sort((a, b) => poAmountDistanceCents(a, amount) - poAmountDistanceCents(b, amount));
  }
  return hits.slice(0, Math.max(0, q.limit ?? DEFAULT_PO_SEARCH_LIMIT));
}

/**
 * Search paid past bills. invoiceNumber matches after normalizeInvoiceNumber(). Filters combine
 * (AND); `amountCents` matches within `toleranceCents` (default 0, exact). Newest paid first.
 * Default limit 10.
 */
export function searchPastBills(q: {
  vendorId?: string;
  invoiceNumber?: string;
  amountCents?: number;
  toleranceCents?: number;
  limit?: number;
}): PastBill[] {
  const indexes = seedQueryIndexes();
  const wantedNumber = q.invoiceNumber === undefined ? null : normalizeInvoiceNumber(q.invoiceNumber);
  // A number that normalizes to nothing ('INV', '#') can't identify a bill.
  if (wantedNumber === "") return [];
  const tolerance = Math.abs(q.toleranceCents ?? 0);
  const limit = Math.max(0, q.limit ?? DEFAULT_PAST_BILL_SEARCH_LIMIT);

  const found: PastBill[] = [];
  for (const bill of indexes.pastBillsNewestFirst) {
    if (found.length >= limit) break;
    if (q.vendorId && bill.vendorId !== q.vendorId) continue;
    if (wantedNumber !== null && indexes.pastBillNumbers.get(bill.id) !== wantedNumber) continue;
    if (q.amountCents !== undefined && Math.abs(bill.amountCents - q.amountCents) > tolerance) continue;
    found.push(bill);
  }
  return found;
}
