/**
 * The books: 30 purchase orders with their deliveries, and 12 months of paid bills.
 *
 * Purchase orders are either job POs (lines and deliveries written out below) or blanket POs for
 * consumables (weekly/biweekly releases with generated quantities; the PO quantity is set with
 * headroom above everything released). A delivery is invoiced the next business day; it is in the
 * paid history when the Friday payment-run policy would have paid that invoice by 2026-12-11.
 * Every later delivery is unbilled, and the inbox and eval bills claim those (each at most once).
 */
import type { Delivery, POLine, PurchaseOrder } from "@/lib/domain/types";
import { makeInvoiceLine, sumInvoiceLines, type InvoiceLine } from "@/lib/seed/invoice-document";
import {
  chargesForNonPoBill,
  counterTicketCharges,
  summitServiceCharges,
  totalOfCharges,
  type PrintedCharges,
  type RidgelineProgram,
} from "./bill-models";
import {
  DEMO_TODAY,
  HISTORY_START,
  LAST_PAYMENT_RUN,
  addDays,
  nextBusinessDay,
  paymentRunFor,
  weekdayOf,
  weekdaysBetween,
} from "./calendar";
import type { InvoiceNumberBook } from "./numbering";
import { createSeededRandom } from "./prng";
import { VENDORS, catalogItem, vendorProfile, type VendorProfile } from "./world";

// ---------------------------------------------------------------------------
// Purchase order plans
// ---------------------------------------------------------------------------

interface JobPoPlan {
  kind: "job";
  id: string;
  vendorId: string;
  issuedOn: string;
  /** Job site printed as "Ship to" (null: delivered to the shop). */
  site: { name: string; street: string } | null;
  lines: [sku: string, qty: number][];
  deliveries: { on: string; items: [sku: string, qty: number][] }[];
}

interface BlanketPoPlan {
  kind: "blanket";
  id: string;
  vendorId: string;
  issuedOn: string;
  /** Quantity range per release, per sku. */
  mix: [sku: string, min: number, max: number][];
  /** `force` pins a release's quantity for a sku (the random draw is still made and discarded). */
  releases: { on: string; force?: [sku: string, qty: number][] }[];
}

type PoPlan = JobPoPlan | BlanketPoPlan;

const PO_PLANS: PoPlan[] = [
  {
    kind: "job",
    id: "PO-1021",
    vendorId: "v-harbor",
    issuedOn: "2025-12-03",
    site: { name: "Larch Street furnace swaps", street: "18-24 Larch Street" },
    lines: [["HM-FUR80", 3], ["HM-COIL36", 3], ["HM-CPUMP", 2]],
    deliveries: [{ on: "2025-12-10", items: [["HM-FUR80", 3], ["HM-COIL36", 3], ["HM-CPUMP", 2]] }],
  },
  {
    kind: "job",
    id: "PO-1022",
    vendorId: "v-allied",
    issuedOn: "2026-01-14",
    site: { name: "Dunmore residence", street: "61 Dunmore Court" },
    lines: [["AS-HP48", 1], ["AS-AH48", 1], ["AS-HKT10", 1], ["AS-LS50", 1], ["AS-PAD36", 1], ["AS-DSC60", 1]],
    deliveries: [
      { on: "2026-01-22", items: [["AS-HP48", 1], ["AS-AH48", 1], ["AS-HKT10", 1], ["AS-LS50", 1], ["AS-PAD36", 1], ["AS-DSC60", 1]] },
    ],
  },
  {
    kind: "job",
    id: "PO-1023",
    vendorId: "v-pioneer",
    issuedOn: "2026-02-11",
    site: null,
    lines: [["PRS-410A-25", 6], ["PRS-454B-25", 4], ["PRS-RCV50", 2], ["PRS-N2-80", 2]],
    deliveries: [
      { on: "2026-02-17", items: [["PRS-410A-25", 6], ["PRS-RCV50", 2], ["PRS-N2-80", 2]] },
      { on: "2026-03-03", items: [["PRS-454B-25", 4]] },
    ],
  },
  {
    kind: "job",
    id: "PO-1024",
    vendorId: "v-metro",
    issuedOn: "2026-03-16",
    site: { name: "Orchard Glen new build", street: "5 Orchard Glen Way" },
    lines: [["MSM-TRUNK8", 24], ["MSM-TO8", 30], ["MSM-BOOT-C10", 4], ["MSM-PLN20", 3], ["MSM-TAPE-C24", 1], ["MSM-EL6-C12", 2]],
    deliveries: [
      {
        on: "2026-03-20",
        items: [["MSM-TRUNK8", 24], ["MSM-TO8", 30], ["MSM-BOOT-C10", 4], ["MSM-PLN20", 3], ["MSM-TAPE-C24", 1], ["MSM-EL6-C12", 2]],
      },
    ],
  },
  {
    kind: "job",
    id: "PO-1025",
    vendorId: "v-harbor",
    issuedOn: "2026-04-13",
    site: null,
    lines: [["HM-AC24", 2], ["HM-AC36", 2], ["HM-HP36", 1], ["HM-LS35", 5], ["HM-PAD32", 5]],
    deliveries: [
      { on: "2026-04-20", items: [["HM-AC24", 2], ["HM-AC36", 2], ["HM-LS35", 4], ["HM-PAD32", 4]] },
      { on: "2026-05-04", items: [["HM-HP36", 1], ["HM-LS35", 1], ["HM-PAD32", 1]] },
    ],
  },
  {
    kind: "job",
    id: "PO-1026",
    vendorId: "v-windlass",
    issuedOn: "2026-05-11",
    site: { name: "Fairview Clinic rooftop unit", street: "400 Fairview Avenue" },
    lines: [["WCR-CRANE35", 5], ["WCR-RIGGER", 8], ["WCR-MOB", 1]],
    deliveries: [{ on: "2026-05-19", items: [["WCR-CRANE35", 5], ["WCR-RIGGER", 8], ["WCR-MOB", 1]] }],
  },
  {
    kind: "job",
    id: "PO-1027",
    vendorId: "v-copperwick",
    issuedOn: "2026-06-15",
    site: { name: "Hillcrest Road zoning retrofit", street: "212 Hillcrest Road" },
    lines: [["CWC-ZP3", 2], ["CWC-ZD8", 6], ["CWC-T900W", 4], ["CWC-RS", 4]],
    deliveries: [{ on: "2026-06-22", items: [["CWC-ZP3", 2], ["CWC-ZD8", 6], ["CWC-T900W", 4], ["CWC-RS", 4]] }],
  },
  {
    kind: "blanket",
    id: "PO-1028",
    vendorId: "v-tallgrass",
    issuedOn: "2026-07-20",
    mix: [
      ["TFS-16251-C12", 6, 10],
      ["TFS-20251-C12", 4, 8],
      ["TFS-14201-C12", 1, 3],
      ["TFS-16254", 0, 4],
      ["TFS-20255", 0, 3],
    ],
    releases: [
      { on: "2026-07-27" },
      { on: "2026-08-10" },
      { on: "2026-08-24" },
      { on: "2026-09-08" },
      { on: "2026-09-21" },
      { on: "2026-10-05" },
      { on: "2026-10-19" },
      { on: "2026-11-02" },
      { on: "2026-11-18" },
      { on: "2026-11-23" },
      { on: "2026-11-30" },
      { on: "2026-12-07" },
      { on: "2026-12-10" },
    ],
  },
  {
    kind: "blanket",
    id: "PO-1029",
    vendorId: "v-bramblecrest",
    issuedOn: "2026-08-17",
    mix: [
      ["BES-NM122", 3, 6],
      ["BES-DSC30F", 2, 5],
      ["BES-WHIP34", 2, 6],
      ["BES-BRK30", 2, 4],
      ["BES-CONT30", 2, 6],
      ["BES-CAP455", 4, 10],
    ],
    releases: [
      { on: "2026-08-24" },
      { on: "2026-09-08" },
      { on: "2026-09-21" },
      { on: "2026-10-05" },
      { on: "2026-10-19" },
      { on: "2026-11-03" },
      { on: "2026-11-17" },
      { on: "2026-11-24" },
      { on: "2026-12-01" },
      { on: "2026-12-08" },
    ],
  },
  {
    kind: "blanket",
    id: "PO-1030",
    vendorId: "v-lakemont",
    issuedOn: "2026-09-08",
    mix: [
      ["LMB-ECM12", 2, 3],
      ["LMB-IND", 0, 2],
      ["LMB-CFM14", 1, 3],
      ["LMB-BW108", 0, 2],
      ["LMB-CAP10-B10", 1, 2],
    ],
    releases: [
      { on: "2026-09-15" },
      { on: "2026-09-29" },
      { on: "2026-10-13" },
      { on: "2026-10-27" },
      { on: "2026-11-10" },
      { on: "2026-11-17" },
      { on: "2026-11-25" },
      { on: "2026-12-02" },
      { on: "2026-12-09" },
    ],
  },
  {
    kind: "job",
    id: "PO-1031",
    vendorId: "v-metro",
    issuedOn: "2026-10-05",
    site: { name: "Linden Court remodel", street: "33 Linden Court" },
    lines: [["MSM-EL6-C12", 10], ["MSM-PIPE6", 40]],
    deliveries: [
      { on: "2026-10-16", items: [["MSM-EL6-C12", 4], ["MSM-PIPE6", 40]] },
      { on: "2026-12-08", items: [["MSM-EL6-C12", 6]] },
    ],
  },
  {
    kind: "blanket",
    id: "PO-1032",
    vendorId: "v-quarrylane",
    issuedOn: "2026-10-07",
    mix: [
      ["QLP-BLK34", 4, 10],
      ["QLP-CSST34", 1, 2],
      ["QLP-BV34", 2, 6],
      ["QLP-FLEX48", 2, 6],
      ["QLP-SDT34", 2, 6],
      ["QLP-FIT-B25", 1, 2],
    ],
    releases: [{ on: "2026-10-14" }, { on: "2026-10-28" }, { on: "2026-11-09" }, { on: "2026-11-19" }, { on: "2026-12-02" }],
  },
  {
    kind: "job",
    id: "PO-1033",
    vendorId: "v-allied",
    issuedOn: "2026-10-12",
    site: { name: "Birchwood Dental office", street: "90 Birchwood Plaza" },
    lines: [["AS-MS12", 3], ["AS-MSLS", 3], ["AS-WALL", 3]],
    deliveries: [{ on: "2026-10-20", items: [["AS-MS12", 3], ["AS-MSLS", 3], ["AS-WALL", 3]] }],
  },
  {
    kind: "blanket",
    id: "PO-1034",
    vendorId: "v-sablecrest",
    issuedOn: "2026-10-19",
    mix: [
      ["SIS-FD8", 4, 10],
      ["SIS-FD6", 4, 10],
      ["SIS-WRAP6", 2, 6],
      ["SIS-PI78-B30", 1, 2],
    ],
    releases: [{ on: "2026-10-26" }, { on: "2026-11-09" }, { on: "2026-11-18" }, { on: "2026-11-30" }, { on: "2026-12-09" }],
  },
  {
    kind: "job",
    id: "PO-1035",
    vendorId: "v-harbor",
    issuedOn: "2026-10-21",
    site: { name: "Brookside Apartments", street: "410 Brookside Drive" },
    lines: [["HM-FUR60", 4], ["HM-COIL36", 4], ["HM-CPUMP", 4]],
    deliveries: [
      { on: "2026-10-28", items: [["HM-FUR60", 2], ["HM-COIL36", 2], ["HM-CPUMP", 2]] },
      { on: "2026-11-24", items: [["HM-FUR60", 1], ["HM-COIL36", 1]] },
      { on: "2026-12-03", items: [["HM-FUR60", 1], ["HM-COIL36", 1], ["HM-CPUMP", 2]] },
    ],
  },
  {
    kind: "blanket",
    id: "PO-1036",
    vendorId: "v-copperwick",
    issuedOn: "2026-10-26",
    mix: [
      ["CWC-T400", 2, 5],
      ["CWC-T900W", 2, 5],
      ["CWC-RS", 1, 4],
      ["CWC-ZD8", 0, 3],
    ],
    releases: [{ on: "2026-11-02" }, { on: "2026-11-20" }, { on: "2026-12-01" }, { on: "2026-12-08" }],
  },
  {
    kind: "blanket",
    id: "PO-1037",
    vendorId: "v-pioneer",
    issuedOn: "2026-10-28",
    mix: [
      ["PRS-454B-25", 1, 3],
      ["PRS-410A-25", 0, 2],
      ["PRS-RCV50", 0, 1],
      ["PRS-N2-80", 1, 4],
      ["PRS-FD38-B12", 0, 1],
    ],
    // Releases 2 and 3 are pinned so they don't repeat release 1 exactly: a legitimate bill for
    // the same amount as one paid in the last 30 days would (rightly) be held as a possible
    // duplicate (R-DUP-AMOUNT), and these two are billed in the eval sets as clean bills.
    releases: [
      { on: "2026-11-02" },
      { on: "2026-11-19", force: [["PRS-454B-25", 2]] },
      { on: "2026-11-27", force: [["PRS-N2-80", 3]] },
      { on: "2026-12-03" },
      { on: "2026-12-10", force: [["PRS-FD38-B12", 1]] },
    ],
  },
  {
    kind: "job",
    id: "PO-1038",
    vendorId: "v-allied",
    issuedOn: "2026-11-02",
    site: { name: "Rennick residence", street: "7 Rennick Lane" },
    lines: [["AS-HP48", 1], ["AS-AH48", 1], ["AS-HKT10", 1], ["AS-LS50", 2], ["AS-PAD36", 1], ["AS-DSC60", 2], ["AS-CT900", 1]],
    // The communicating thermostat is back-ordered: deliveries support $7,950.00 of the $8,594.00 PO.
    deliveries: [
      { on: "2026-12-04", items: [["AS-HP48", 1], ["AS-AH48", 1], ["AS-HKT10", 1], ["AS-LS50", 2], ["AS-PAD36", 1], ["AS-DSC60", 2]] },
    ],
  },
  {
    kind: "blanket",
    id: "PO-1039",
    vendorId: "v-metro",
    issuedOn: "2026-11-04",
    mix: [
      ["MSM-EL4-C12", 1, 3],
      ["MSM-BOOT-C10", 1, 3],
      ["MSM-TO8", 4, 12],
      ["MSM-TRUNK8", 6, 12],
      ["MSM-TAPE-C24", 0, 1],
      ["MSM-PLN20", 0, 2],
    ],
    releases: [{ on: "2026-11-09" }, { on: "2026-11-20" }, { on: "2026-11-30" }, { on: "2026-12-04" }, { on: "2026-12-10" }],
  },
  {
    kind: "job",
    id: "PO-1040",
    vendorId: "v-windlass",
    issuedOn: "2026-11-06",
    site: { name: "Winter rooftop unit sets", street: "Various job sites" },
    lines: [["WCR-CRANE35", 14], ["WCR-RIGGER", 28], ["WCR-MOB", 3]],
    deliveries: [
      { on: "2026-11-11", items: [["WCR-CRANE35", 4], ["WCR-RIGGER", 8], ["WCR-MOB", 1]] },
      { on: "2026-12-03", items: [["WCR-CRANE35", 3], ["WCR-RIGGER", 6], ["WCR-MOB", 1]] },
      { on: "2026-12-08", items: [["WCR-CRANE35", 5], ["WCR-RIGGER", 10], ["WCR-MOB", 1]] },
    ],
  },
  {
    kind: "job",
    id: "PO-1041",
    vendorId: "v-tallgrass",
    issuedOn: "2026-11-09",
    site: { name: "Kessler Medical Building", street: "250 Kessler Boulevard" },
    lines: [["TFS-16254", 20], ["TFS-20255", 20]],
    deliveries: [{ on: "2026-11-30", items: [["TFS-16254", 20], ["TFS-20255", 20]] }],
  },
  {
    kind: "job",
    id: "PO-1042",
    vendorId: "v-harbor",
    issuedOn: "2026-11-12",
    site: { name: "Oakview Townhomes", street: "1400 Oakview Drive" },
    lines: [["HM-AC36", 2], ["HM-FUR80", 2], ["HM-LS35", 2], ["HM-PAD32", 2], ["HM-CPUMP", 1]],
    deliveries: [{ on: "2026-12-07", items: [["HM-AC36", 2], ["HM-FUR80", 2], ["HM-LS35", 2], ["HM-PAD32", 2], ["HM-CPUMP", 1]] }],
  },
  {
    kind: "job",
    id: "PO-1043",
    vendorId: "v-harbor",
    issuedOn: "2026-11-16",
    site: { name: "Maple Court triplex", street: "8 Maple Court" },
    lines: [["HM-HP36", 3], ["HM-AH36", 3], ["HM-LS35", 3], ["HM-PAD32", 3]],
    deliveries: [
      { on: "2026-11-25", items: [["HM-HP36", 1], ["HM-AH36", 1], ["HM-LS35", 1], ["HM-PAD32", 1]] },
      { on: "2026-12-02", items: [["HM-HP36", 1], ["HM-AH36", 1]] },
      { on: "2026-12-10", items: [["HM-HP36", 1], ["HM-AH36", 1], ["HM-LS35", 2], ["HM-PAD32", 2]] },
    ],
  },
  {
    kind: "job",
    id: "PO-1044",
    vendorId: "v-bramblecrest",
    issuedOn: "2026-11-18",
    site: { name: "Fenwick Bakery rooftop circuits", street: "52 Mill Street" },
    lines: [["BES-DSC30F", 6], ["BES-WHIP34", 6], ["BES-BRK30", 6], ["BES-NM122", 4]],
    deliveries: [{ on: "2026-11-23", items: [["BES-DSC30F", 6], ["BES-WHIP34", 6], ["BES-BRK30", 6], ["BES-NM122", 4]] }],
  },
  {
    kind: "job",
    id: "PO-1045",
    vendorId: "v-allied",
    issuedOn: "2026-11-19",
    site: { name: "Cedar Hollow Church", street: "300 Cedar Hollow Road" },
    lines: [["AS-MS12", 4], ["AS-MSLS", 4], ["AS-WALL", 4], ["AS-DSC60", 4]],
    deliveries: [
      { on: "2026-11-24", items: [["AS-MS12", 2], ["AS-MSLS", 2], ["AS-WALL", 2]] },
      { on: "2026-12-01", items: [["AS-MS12", 1], ["AS-MSLS", 1], ["AS-WALL", 1], ["AS-DSC60", 4]] },
      { on: "2026-12-09", items: [["AS-MS12", 1], ["AS-MSLS", 1], ["AS-WALL", 1]] },
    ],
  },
  {
    kind: "job",
    id: "PO-1046",
    vendorId: "v-lakemont",
    issuedOn: "2026-11-23",
    site: null,
    lines: [["LMB-ECM12", 4], ["LMB-CAP10-B10", 2]],
    // One ECM motor is back-ordered.
    deliveries: [{ on: "2026-12-01", items: [["LMB-ECM12", 3], ["LMB-CAP10-B10", 2]] }],
  },
  {
    kind: "job",
    id: "PO-1047",
    vendorId: "v-pioneer",
    issuedOn: "2026-11-25",
    site: null,
    lines: [["PRS-454B-25", 5], ["PRS-RCV50", 2], ["PRS-FD38-B12", 1], ["PRS-N2-80", 4]],
    deliveries: [{ on: "2026-12-07", items: [["PRS-454B-25", 5], ["PRS-RCV50", 2], ["PRS-FD38-B12", 1], ["PRS-N2-80", 4]] }],
  },
  {
    kind: "job",
    id: "PO-1048",
    vendorId: "v-copperwick",
    issuedOn: "2026-11-30",
    site: { name: "Hillside School zoning", street: "1 Schoolhouse Lane" },
    lines: [["CWC-ZP3", 3], ["CWC-ZD8", 9], ["CWC-T900W", 3], ["CWC-RS", 3]],
    deliveries: [
      { on: "2026-12-03", items: [["CWC-ZP3", 2], ["CWC-ZD8", 6], ["CWC-T900W", 2], ["CWC-RS", 2]] },
      { on: "2026-12-10", items: [["CWC-ZP3", 1], ["CWC-ZD8", 3], ["CWC-T900W", 1], ["CWC-RS", 1]] },
    ],
  },
  {
    kind: "job",
    id: "PO-1049",
    vendorId: "v-quarrylane",
    issuedOn: "2026-12-02",
    site: { name: "Riverside Grill gas line", street: "77 River Road" },
    lines: [["QLP-CSST34", 4], ["QLP-BV34", 6], ["QLP-FLEX48", 4], ["QLP-SDT34", 4], ["QLP-BLK34", 10]],
    deliveries: [
      { on: "2026-12-07", items: [["QLP-CSST34", 2], ["QLP-BV34", 3], ["QLP-FLEX48", 2], ["QLP-SDT34", 2], ["QLP-BLK34", 5]] },
      { on: "2026-12-11", items: [["QLP-CSST34", 2], ["QLP-BV34", 3], ["QLP-FLEX48", 2], ["QLP-SDT34", 2], ["QLP-BLK34", 4]] },
    ],
  },
  {
    kind: "job",
    id: "PO-1050",
    vendorId: "v-harbor",
    issuedOn: "2026-12-09",
    site: { name: "Pruitt residence", street: "19 Pruitt Lane" },
    lines: [["HM-AC36", 1], ["HM-FUR80", 1], ["HM-COIL36", 1]],
    deliveries: [],
  },
];

// ---------------------------------------------------------------------------
// Built ledger
// ---------------------------------------------------------------------------

export interface LedgerDelivery {
  delivery: Delivery;
  po: PurchaseOrder;
  vendor: VendorProfile;
  /** The supplier invoices a delivery on the next business day. */
  invoiceDate: string;
  dueDate: string;
  /** At PO prices. */
  valueCents: number;
  /** Already invoiced and paid (in past-bills.json). */
  billedInHistory: boolean;
}

export interface LedgerOrder {
  po: PurchaseOrder;
  vendor: VendorProfile;
  /** Ship-to lines for job POs; null for stock and blanket POs (delivered to the shop). */
  shipTo: string[] | null;
  jobName: string | null;
  deliveries: LedgerDelivery[];
}

export interface PlannedPastBill {
  key: string;
  vendor: VendorProfile;
  invoiceDate: string;
  dueDate: string;
  paidOn: string;
  poId: string | null;
  deliveryId: string | null;
  /** What the invoice printed (kept in memory so a duplicate can re-print it). */
  charges: PrintedCharges;
  /** Billed quantities in PO units, for PO-linked bills. */
  poLines: { sku: string; qty: number; unitPriceCents: number }[] | null;
  amountCents: number;
}

export function poLineFor(po: PurchaseOrder, sku: string): POLine {
  const line = po.lines.find((l) => l.sku === sku);
  if (!line) throw new Error(`${po.id} has no line for ${sku}`);
  return line;
}

export function deliveryValueCents(po: PurchaseOrder, delivery: Delivery): number {
  return delivery.lines.reduce((sum, l) => sum + l.qtyReceived * poLineFor(po, l.sku).unitPriceCents, 0);
}

/**
 * The lines a supplier prints for a delivery: PO descriptions and units, or the pack's contents
 * one by one for suppliers that bill packs as eaches (72 ea at $17.00 = 6 cases at $204.00).
 */
export function invoiceLinesForDelivery(
  order: LedgerOrder,
  delivery: Delivery,
  opts: { packsAsEach?: boolean; substitute?: { sku: string; description: string } } = {},
): InvoiceLine[] {
  const packsAsEach = opts.packsAsEach ?? order.vendor.style.billsPacksAsEach;
  return delivery.lines.map((received) => {
    const poLine = poLineFor(order.po, received.sku);
    const catalog = catalogItem(order.vendor, received.sku);
    const description = opts.substitute?.sku === received.sku ? opts.substitute.description : poLine.description;
    if (packsAsEach && poLine.packSize) {
      const eachDescription = opts.substitute?.sku === received.sku ? description : (catalog.eachDescription ?? poLine.description);
      return makeInvoiceLine(eachDescription, received.qtyReceived * poLine.packSize, "ea", poLine.unitPriceCents / poLine.packSize);
    }
    return makeInvoiceLine(description, received.qtyReceived, poLine.unit, poLine.unitPriceCents);
  });
}

function poLinesFromPlan(vendor: VendorProfile, quantities: [string, number][]): POLine[] {
  return quantities.map(([sku, qty]) => {
    const catalog = catalogItem(vendor, sku);
    const line: POLine = { sku, description: catalog.description, unit: catalog.unit, qty, unitPriceCents: catalog.priceCents };
    if (catalog.packSize) line.packSize = catalog.packSize;
    return line;
  });
}

function blanketReleases(plan: BlanketPoPlan): { on: string; items: [string, number][] }[] {
  const rng = createSeededRandom(`blanket:${plan.id}`);
  return plan.releases.map((release) => {
    const forced = new Map(release.force ?? []);
    const items: [string, number][] = [];
    for (const [sku, min, max] of plan.mix) {
      // Always draw, even when the quantity is forced, so forcing one release never shifts the
      // quantities generated for the releases after it.
      const drawn = rng.int(min, max);
      const qty = forced.get(sku) ?? drawn;
      if (qty > 0) items.push([sku, qty]);
    }
    return { on: release.on, items };
  });
}

/** Blanket PO quantity: everything released so far plus some headroom, rounded up to a multiple of 5. */
function blanketQuantity(released: number): number {
  return Math.ceil((released * 1.15 + 1) / 5) * 5;
}

export function buildLedgerOrders(): LedgerOrder[] {
  return PO_PLANS.map((plan) => {
    const vendor = vendorProfile(plan.vendorId);
    const deliveryPlans = plan.kind === "job" ? plan.deliveries : blanketReleases(plan);
    let quantities: [string, number][];
    if (plan.kind === "job") {
      quantities = plan.lines;
    } else {
      quantities = plan.mix.map(([sku]) => {
        const released = deliveryPlans.reduce((sum, d) => sum + (d.items.find(([s]) => s === sku)?.[1] ?? 0), 0);
        return [sku, blanketQuantity(released)];
      });
    }
    const lines = poLinesFromPlan(vendor, quantities);
    const po: PurchaseOrder = {
      id: plan.id,
      vendorId: vendor.id,
      issuedOn: plan.issuedOn,
      status: "open",
      lines,
      totalCents: lines.reduce((sum, l) => sum + l.qty * l.unitPriceCents, 0),
    };
    const poNumber = plan.id.replace(/^PO-/, "");
    const deliveries: LedgerDelivery[] = deliveryPlans.map((planned, index) => {
      const delivery: Delivery = {
        id: `DEL-${poNumber}-${index + 1}`,
        poId: po.id,
        receivedOn: planned.on,
        lines: planned.items.map(([sku, qtyReceived]) => ({ sku, qtyReceived })),
      };
      const invoiceDate = nextBusinessDay(planned.on);
      const dueDate = addDays(invoiceDate, vendor.termsDays);
      const paidOn = paymentRunFor(invoiceDate, dueDate);
      return {
        delivery,
        po,
        vendor,
        invoiceDate,
        dueDate,
        valueCents: deliveryValueCents(po, delivery),
        billedInHistory: paidOn <= LAST_PAYMENT_RUN,
      };
    });
    const fullyDelivered = lines.every(
      (line) => deliveries.reduce((sum, d) => sum + (d.delivery.lines.find((l) => l.sku === line.sku)?.qtyReceived ?? 0), 0) >= line.qty,
    );
    po.status = fullyDelivered && deliveries.every((d) => d.billedInHistory) ? "closed" : "open";
    const site = plan.kind === "job" ? plan.site : null;
    return {
      po,
      vendor,
      shipTo: site ? [site.name, site.street, "Kettle Creek, OH 44730"] : null,
      jobName: site?.name ?? null,
      deliveries,
    };
  });
}

// ---------------------------------------------------------------------------
// Paid history
// ---------------------------------------------------------------------------

function isInHistoryWindow(paidOn: string): boolean {
  return paidOn >= HISTORY_START && paidOn <= LAST_PAYMENT_RUN;
}

/** A bill on the schedule or a random day, if the payment-run policy paid it inside the 12-month window. */
function plannedNonPoBill(
  vendor: VendorProfile,
  key: string,
  invoiceDate: string,
  charges: PrintedCharges,
): PlannedPastBill | null {
  const dueDate = addDays(invoiceDate, vendor.termsDays);
  const paidOn = paymentRunFor(invoiceDate, dueDate);
  if (!isInHistoryWindow(paidOn)) return null;
  return {
    key,
    vendor,
    invoiceDate,
    dueDate,
    paidOn,
    poId: null,
    deliveryId: null,
    charges,
    poLines: null,
    amountCents: totalOfCharges(charges),
  };
}

/** Busier months for equipment: heating (Nov-Feb) and cooling (Jun-Aug) seasons. */
function seasonalFactor(isoDate: string): number {
  const month = Number(isoDate.slice(5, 7));
  if ([11, 12, 1, 2, 6, 7, 8].includes(month)) return 1.3;
  if ([4, 5, 9, 10].includes(month)) return 0.75;
  return 1;
}

const SCHEDULE_START = "2025-11-01";

function scheduledDates(vendor: VendorProfile): string[] {
  const first = vendor.firstBillOn > SCHEDULE_START ? vendor.firstBillOn : SCHEDULE_START;
  const pattern = vendor.billing;
  const dates: string[] = [];
  switch (pattern.kind) {
    case "ridgeline-statements":
    case "monthly": {
      const day = pattern.kind === "monthly" ? pattern.dayOfMonth : 5;
      for (let year = 2025; year <= 2026; year++) {
        for (let month = 1; month <= 12; month++) {
          const date = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
          if (date >= first && date <= DEMO_TODAY) dates.push(date);
        }
      }
      break;
    }
    case "biweekly": {
      for (let date = pattern.anchor; date >= first; date = addDays(date, -14)) dates.unshift(date);
      for (let date = addDays(pattern.anchor, 14); date <= DEMO_TODAY; date = addDays(date, 14)) dates.push(date);
      break;
    }
    case "weekly": {
      for (const date of weekdaysBetween(first, DEMO_TODAY)) {
        if (weekdayOf(date) === pattern.weekday) dates.push(date);
      }
      break;
    }
    case "adhoc":
    case "po":
      throw new Error(`${vendor.id} has no fixed schedule`);
  }
  return dates;
}

/**
 * Plans every paid bill in the window and reserves its invoice number. PO-linked bills come from
 * billed deliveries; the rest follow each supplier's schedule or ad-hoc rate.
 */
export function planPastBills(orders: LedgerOrder[], book: InvoiceNumberBook): PlannedPastBill[] {
  const planned: PlannedPastBill[] = [];

  for (const order of orders) {
    for (const delivered of order.deliveries) {
      if (!delivered.billedInHistory) continue;
      const lines = invoiceLinesForDelivery(order, delivered.delivery);
      const charges: PrintedCharges = {
        lines,
        tax: order.vendor.style.taxLabel === null ? null : { label: order.vendor.style.taxLabel, cents: 0 },
        meta: [],
      };
      const paidOn = paymentRunFor(delivered.invoiceDate, delivered.dueDate);
      if (!isInHistoryWindow(paidOn)) throw new Error(`${delivered.delivery.id} was paid outside the 12-month window`);
      if (sumInvoiceLines(lines) !== delivered.valueCents) throw new Error(`${delivered.delivery.id}: printed lines don't match the PO value`);
      planned.push({
        key: `past:${delivered.delivery.id}`,
        vendor: order.vendor,
        invoiceDate: delivered.invoiceDate,
        dueDate: delivered.dueDate,
        paidOn,
        poId: order.po.id,
        deliveryId: delivered.delivery.id,
        charges,
        poLines: delivered.delivery.lines.map((l) => ({
          sku: l.sku,
          qty: l.qtyReceived,
          unitPriceCents: poLineFor(order.po, l.sku).unitPriceCents,
        })),
        amountCents: delivered.valueCents,
      });
    }
  }

  for (const vendor of VENDORS) {
    const rng = createSeededRandom(`past-bills:${vendor.id}`);
    const pattern = vendor.billing;
    if (pattern.kind === "po" || pattern.kind === "adhoc") {
      const perMonth = pattern.kind === "po" ? pattern.counterTicketsPerMonth : pattern.perMonth;
      if (perMonth === 0) continue;
      const first = vendor.firstBillOn > SCHEDULE_START ? vendor.firstBillOn : SCHEDULE_START;
      for (const date of weekdaysBetween(first, LAST_PAYMENT_RUN)) {
        const seasonal = pattern.kind === "po" && vendor.catalog.some((c) => c.priceCents >= 100000) ? seasonalFactor(date) : 1;
        if (!rng.chance((perMonth * seasonal) / 21.7)) continue;
        const charges =
          pattern.kind === "po"
            ? counterTicketCharges(vendor, rng)
            : chargesForNonPoBill(vendor, rng, {
                invoiceDate: date,
                oakhurstSize: vendor.id === "v-oakhurst" && rng.chance(0.15) ? "major" : "routine",
              });
        const bill = plannedNonPoBill(vendor, `past:${vendor.id}:${date}:${planned.length}`, date, charges);
        if (bill) planned.push(bill);
      }
      continue;
    }
    for (const date of scheduledDates(vendor)) {
      if (vendor.id === "v-ridgeline") {
        for (const program of ["vans", "trucks"] as RidgelineProgram[]) {
          const charges = chargesForNonPoBill(vendor, rng, { invoiceDate: date, ridgelineProgram: program });
          const bill = plannedNonPoBill(vendor, `past:${vendor.id}:${date}:${program}`, date, charges);
          if (bill) planned.push(bill);
        }
        continue;
      }
      // Bill-05's original: INV-7781, $412.50, paid 2026-11-20.
      const isInv7781 = vendor.id === "v-summit" && date === "2026-11-05";
      const charges = isInv7781
        ? summitServiceCharges(vendor, rng, { shirts: 70, pants: 42 })
        : chargesForNonPoBill(vendor, rng, { invoiceDate: date });
      const bill = plannedNonPoBill(vendor, `past:${vendor.id}:${date}`, date, charges);
      if (bill) planned.push(bill);
    }
  }

  planned.sort((a, b) => a.invoiceDate.localeCompare(b.invoiceDate) || a.key.localeCompare(b.key));
  for (const bill of planned) {
    if (weekdayOf(bill.paidOn) !== 5) {
      throw new Error(`${bill.key} is not paid on a Friday`);
    }
    const fixed = bill.vendor.id === "v-summit" && bill.invoiceDate === "2026-11-05" ? 7781 : undefined;
    book.reserve(bill.key, bill.vendor.id, bill.invoiceDate, fixed);
  }
  return planned;
}
