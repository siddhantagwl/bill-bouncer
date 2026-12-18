/**
 * TEST SUPPORT ONLY. A tiny stand-in for '@/lib/seed' and '@/lib/seed/queries' so the check
 * engine's unit tests don't depend on the real seed data. Used through vi.mock:
 *
 *   vi.mock("@/lib/seed", async () => (await import("./test-support/fake-seed")).fakeSeedModule);
 *   vi.mock("@/lib/seed/queries", async () => (await import("./test-support/fake-seed")).fakeSeedQueriesModule);
 *
 * All routing numbers start with 5 (not a Federal Reserve district), so none is a real bank's.
 */
import { fingerprintAccount } from "@/lib/domain/fingerprint";
import type { Delivery, PastBill, PurchaseOrder, Vendor } from "@/lib/domain/types";
import type { PoSearchHit, VendorLookup } from "@/lib/seed/queries";

/** A 9-digit routing number that passes the ABA checksum, built from its first 8 digits. */
export function makeFakeRoutingNumber(first8: string): string {
  const d = first8.split("").map(Number);
  const partial = 3 * (d[0] + d[3] + d[6]) + 7 * (d[1] + d[4] + d[7]) + (d[2] + d[5]);
  return `${first8}${(10 - (partial % 10)) % 10}`;
}

export const FAKE_TODAY = "2026-12-14";

export const HARBOR_ROUTING = makeFakeRoutingNumber("50000001");
export const HARBOR_ACCOUNT = "000040074471";
export const PIONEER_ROUTING = makeFakeRoutingNumber("50000002");
export const PIONEER_ACCOUNT = "000077001234";
export const SCAM_ROUTING = makeFakeRoutingNumber("59999990");
export const SCAM_ACCOUNT_9921 = "000412349921";
export const SCAM_ACCOUNT_3318 = "000555013318";

function makeVendor(input: {
  id: string;
  name: string;
  domain: string;
  phone: string;
  routing?: string;
  account?: string;
  timesPaid: number;
  typical: [number, number];
  billsWithoutPo?: Vendor["billsWithoutPo"];
}): Vendor {
  const routing = input.routing ?? makeFakeRoutingNumber(`5${input.phone.replace(/\D/g, "").padStart(7, "0").slice(-7)}`);
  const account = input.account ?? `0000${input.phone.replace(/\D/g, "").padStart(8, "0").slice(-8)}`;
  return {
    id: input.id,
    name: input.name,
    category: "supplier",
    emailDomains: [input.domain],
    contact: { name: "Accounts", email: `ar@${input.domain}`, phone: input.phone },
    remitAddress: "1 Test Way, Testville",
    bankOnFile: {
      bankName: "Example Test Bank",
      routingNumber: routing,
      accountLast4: account.slice(-4),
      fingerprint: fingerprintAccount(routing, account),
    },
    terms: "Net 30",
    since: "2019-03-01",
    timesPaid: input.timesPaid,
    typicalBill: { minCents: input.typical[0], maxCents: input.typical[1] },
    billsWithoutPo: input.billsWithoutPo ?? null,
  };
}

export const FAKE_VENDORS: Vendor[] = [
  makeVendor({ id: "v-harbor", name: "Harbor Mechanical Supply", domain: "harbormech.example", phone: "555-0142", routing: HARBOR_ROUTING, account: HARBOR_ACCOUNT, timesPaid: 14, typical: [400_000, 1_200_000] }),
  makeVendor({ id: "v-ridgeline", name: "Ridgeline Fleet Fuel", domain: "ridgelinefuel.example", phone: "555-0148", timesPaid: 23, typical: [30_000, 45_000], billsWithoutPo: { cadence: "monthly", maxPerWeek: 2 } }),
  makeVendor({ id: "v-metro", name: "Metro Sheet Metal", domain: "metrosheetmetal.example", phone: "555-0151", timesPaid: 9, typical: [50_000, 300_000] }),
  makeVendor({ id: "v-allied", name: "Allied Supply Co.", domain: "alliedsupply.example", phone: "555-0137", timesPaid: 11, typical: [200_000, 1_000_000] }),
  makeVendor({ id: "v-summit", name: "Summit Uniforms", domain: "summituniforms.example", phone: "555-0163", timesPaid: 6, typical: [30_000, 60_000], billsWithoutPo: { cadence: "biweekly", maxPerWeek: 1 } }),
  makeVendor({ id: "v-pioneer", name: "Pioneer Refrigerant Supply", domain: "pioneerrefrigerant.example", phone: "555-0156", routing: PIONEER_ROUTING, account: PIONEER_ACCOUNT, timesPaid: 8, typical: [100_000, 500_000] }),
  makeVendor({ id: "v-northwind", name: "Northwind Controls", domain: "northwindcontrols.example", phone: "555-0170", timesPaid: 3, typical: [50_000, 200_000] }),
];

export const FAKE_PURCHASE_ORDERS: PurchaseOrder[] = [
  {
    id: "PO-1042",
    vendorId: "v-harbor",
    issuedOn: "2026-11-02",
    status: "open",
    lines: [
      { sku: "HM-AHU-5T", description: "5-ton air handler", unit: "ea", qty: 2, unitPriceCents: 352_600 },
      { sku: "HM-COIL-5T", description: "Evaporator coil, 5-ton", unit: "ea", qty: 2, unitPriceCents: 68_000 },
    ],
    totalCents: 841_200,
  },
  {
    id: "PO-1031",
    vendorId: "v-metro",
    issuedOn: "2026-10-20",
    status: "open",
    lines: [{ sku: "MSM-ELB-6", description: "6 in. duct elbow, case of 12", unit: "case", qty: 10, unitPriceCents: 20_400, packSize: 12 }],
    totalCents: 204_000,
  },
  {
    id: "PO-1038",
    vendorId: "v-allied",
    issuedOn: "2026-11-05",
    status: "open",
    lines: [
      { sku: "AS-LINESET", description: "Line set 3/8 x 3/4, 50 ft", unit: "ea", qty: 10, unitPriceCents: 79_500 },
      { sku: "AS-PAD", description: "Condenser pad", unit: "ea", qty: 4, unitPriceCents: 16_100 },
    ],
    totalCents: 859_400,
  },
  {
    id: "PO-1044",
    vendorId: "v-allied",
    issuedOn: "2026-11-21",
    status: "open",
    lines: [{ sku: "AS-FILTER", description: "Pleated filters, case of 12", unit: "case", qty: 5, unitPriceCents: 20_400, packSize: 12 }],
    totalCents: 102_000,
  },
  {
    id: "PO-1047",
    vendorId: "v-pioneer",
    issuedOn: "2026-11-25",
    status: "open",
    lines: [{ sku: "PRS-R410A-25", description: "R-410A refrigerant, 25 lb cylinder", unit: "cyl", qty: 4, unitPriceCents: 74_500 }],
    totalCents: 298_000,
  },
];

export const FAKE_DELIVERIES: Delivery[] = [
  { id: "DEL-1042-1", poId: "PO-1042", receivedOn: "2026-12-08", lines: [{ sku: "HM-AHU-5T", qtyReceived: 2 }, { sku: "HM-COIL-5T", qtyReceived: 2 }] },
  { id: "DEL-1031-1", poId: "PO-1031", receivedOn: "2026-11-03", lines: [{ sku: "MSM-ELB-6", qtyReceived: 4 }] },
  { id: "DEL-1031-2", poId: "PO-1031", receivedOn: "2026-12-04", lines: [{ sku: "MSM-ELB-6", qtyReceived: 6 }] },
  { id: "DEL-1038-1", poId: "PO-1038", receivedOn: "2026-12-02", lines: [{ sku: "AS-LINESET", qtyReceived: 10 }] },
  { id: "DEL-1044-1", poId: "PO-1044", receivedOn: "2026-12-01", lines: [{ sku: "AS-FILTER", qtyReceived: 5 }] },
  { id: "DEL-1047-1", poId: "PO-1047", receivedOn: "2026-12-09", lines: [{ sku: "PRS-R410A-25", qtyReceived: 4 }] },
];

export const FAKE_PAST_BILLS: PastBill[] = [
  {
    id: "pb-summit-7781",
    vendorId: "v-summit",
    invoiceNumber: "INV-7781",
    invoiceDate: "2026-11-10",
    amountCents: 41_250,
    poId: null,
    paidOn: "2026-11-20",
    accountFingerprint: "",
  },
  {
    id: "pb-summit-7790",
    vendorId: "v-summit",
    invoiceNumber: "INV-7790",
    invoiceDate: "2026-11-25",
    amountCents: 39_900,
    poId: null,
    paidOn: "2026-12-01",
    accountFingerprint: "",
  },
  {
    id: "pb-metro-5400",
    vendorId: "v-metro",
    invoiceNumber: "INV-MSM-5400",
    invoiceDate: "2026-11-05",
    amountCents: 81_600,
    poId: "PO-1031",
    lines: [{ sku: "MSM-ELB-6", qty: 4, unitPriceCents: 20_400 }],
    paidOn: "2026-11-12",
    accountFingerprint: "",
  },
  {
    id: "pb-ridgeline-2611",
    vendorId: "v-ridgeline",
    invoiceNumber: "RF-2611",
    invoiceDate: "2026-11-01",
    amountCents: 41_210,
    poId: null,
    paidOn: "2026-11-15",
    accountFingerprint: "",
  },
  {
    id: "pb-harbor-20100",
    vendorId: "v-harbor",
    invoiceNumber: "INV-HM-20100",
    invoiceDate: "2026-10-12",
    amountCents: 512_300,
    poId: "PO-1020",
    paidOn: "2026-10-30",
    accountFingerprint: "",
  },
];

// ---------------------------------------------------------------------------
// The fake modules
// ---------------------------------------------------------------------------

function normalizeVendorName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .replace(/(?:inc|llc|co|corp|company)$/, "");
}

export function fakeNormalizeInvoiceNumber(s: string): string {
  return s
    .toUpperCase()
    .replace(/[\s.#-]/g, "")
    .replace(/^(?:INVOICE|INV)/, "");
}

function buildPoSearchHit(po: PurchaseOrder): PoSearchHit {
  const deliveries = FAKE_DELIVERIES.filter((delivery) => delivery.poId === po.id);
  const delivered: Record<string, number> = {};
  for (const delivery of deliveries) {
    for (const line of delivery.lines) delivered[line.sku] = (delivered[line.sku] ?? 0) + line.qtyReceived;
  }
  const billedQtyBySku: Record<string, number> = {};
  for (const bill of FAKE_PAST_BILLS) {
    if (bill.poId !== po.id) continue;
    for (const line of bill.lines ?? []) billedQtyBySku[line.sku] = (billedQtyBySku[line.sku] ?? 0) + line.qty;
  }
  const unbilledQtyBySku: Record<string, number> = {};
  let unbilledValueCents = 0;
  for (const line of po.lines) {
    const unbilled = Math.max(0, (delivered[line.sku] ?? 0) - (billedQtyBySku[line.sku] ?? 0));
    unbilledQtyBySku[line.sku] = unbilled;
    unbilledValueCents += unbilled * line.unitPriceCents;
  }
  return { po, deliveries, billedQtyBySku, unbilledQtyBySku, unbilledValueCents };
}

export const fakeSeedModule = {
  BUSINESS: {
    name: "Kettle Creek Heating & Air",
    tagline: "A 14-person HVAC contractor. About 45 supplier bills a month.",
    ownerName: "Mike",
    officeManagerName: "Teresa",
    ownerSignsOverCents: 250_000,
  },
  DEMO_TODAY: FAKE_TODAY,
  getVendors: (): Vendor[] => FAKE_VENDORS,
  getVendor: (id: string): Vendor | null => FAKE_VENDORS.find((vendor) => vendor.id === id) ?? null,
  getPurchaseOrders: (): PurchaseOrder[] => FAKE_PURCHASE_ORDERS,
  getPurchaseOrder: (id: string): PurchaseOrder | null => FAKE_PURCHASE_ORDERS.find((po) => po.id === id) ?? null,
  getDeliveries: (poId?: string): Delivery[] => FAKE_DELIVERIES.filter((delivery) => !poId || delivery.poId === poId),
  getPastBills: (): PastBill[] => FAKE_PAST_BILLS,
  getInboxBills: (): never => {
    throw new Error("fake seed: no inbox bills in unit tests");
  },
  getInboxBill: (): null => null,
};

export const fakeSeedQueriesModule = {
  lookupVendor(q: { vendorId?: string; name?: string; emailDomain?: string }): VendorLookup | null {
    if (q.vendorId) {
      const vendor = FAKE_VENDORS.find((v) => v.id === q.vendorId);
      if (vendor) return { vendor, matchedOn: "id" };
    }
    if (q.emailDomain) {
      const domain = q.emailDomain.toLowerCase();
      const vendor = FAKE_VENDORS.find((v) => v.emailDomains.includes(domain));
      if (vendor) return { vendor, matchedOn: "domain" };
    }
    if (q.name) {
      const name = normalizeVendorName(q.name);
      const vendor = FAKE_VENDORS.find((v) => normalizeVendorName(v.name) === name);
      if (vendor) return { vendor, matchedOn: "name" };
    }
    return null;
  },
  searchPurchaseOrders(q: { poId?: string; vendorId?: string }): PoSearchHit[] {
    return FAKE_PURCHASE_ORDERS.filter((po) => (!q.poId || po.id === q.poId) && (!q.vendorId || po.vendorId === q.vendorId)).map(
      buildPoSearchHit,
    );
  },
  searchPastBills(q: { vendorId?: string; invoiceNumber?: string; amountCents?: number; toleranceCents?: number }): PastBill[] {
    return FAKE_PAST_BILLS.filter(
      (bill) =>
        (!q.vendorId || bill.vendorId === q.vendorId) &&
        (!q.invoiceNumber || fakeNormalizeInvoiceNumber(bill.invoiceNumber) === fakeNormalizeInvoiceNumber(q.invoiceNumber)) &&
        (q.amountCents === undefined || Math.abs(bill.amountCents - q.amountCents) <= (q.toleranceCents ?? 0)),
    );
  },
  normalizeInvoiceNumber: fakeNormalizeInvoiceNumber,
};
