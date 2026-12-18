/**
 * The fictional world the seed data lives in: Kettle Creek Heating & Air, its 22 suppliers, their
 * banks, catalogs and the way each supplier's billing system prints invoices and writes emails.
 *
 * Rules (design 1): only .example domains, only 555-01xx phone numbers, made-up names, and routing
 * numbers that are generated (never copied from a real bank). Full account numbers exist only in
 * memory here and on the bills that print them; vendors.json stores routing + last 4 + fingerprint.
 */
import type { DateStyle, InvoiceLayout } from "@/lib/seed/invoice-document";
import { createSeededRandom } from "./prng";

export const KETTLE_CREEK = {
  name: "Kettle Creek Heating & Air",
  addressLines: ["2280 Millbrook Road", "Kettle Creek, OH 44730"],
  phone: "555-0110",
  domain: "kettlecreekhvac.example",
  apEmail: "ap@kettlecreekhvac.example",
  ownerFullName: "Mike Arden",
  ownerFirstName: "Mike",
  officeManagerFullName: "Teresa Vance",
  officeManagerFirstName: "Teresa",
} as const;

export const BILL_TO_LINES = [KETTLE_CREEK.name, "Attn: Accounts Payable", ...KETTLE_CREEK.addressLines];

// ---------------------------------------------------------------------------
// Banks. Routing numbers: 8 generated digits + the ABA check digit. The first two digits are
// drawn from 50-59, a prefix range the Federal Reserve has never assigned, so a generated
// number can't collide with a real bank's.
// ---------------------------------------------------------------------------

export function abaCheckDigit(firstEight: string): number {
  if (!/^\d{8}$/.test(firstEight)) throw new Error(`Need 8 digits, got ${firstEight}`);
  const d = firstEight.split("").map(Number);
  const partial = 3 * (d[0] + d[3] + d[6]) + 7 * (d[1] + d[4] + d[7]) + (d[2] + d[5]);
  return (10 - (partial % 10)) % 10;
}

export function generateRoutingNumber(label: string): string {
  const rng = createSeededRandom(`routing:${label}`);
  const firstEight = `5${rng.digits(7)}`;
  return `${firstEight}${abaCheckDigit(firstEight)}`;
}

/**
 * A full account number of 10-12 digits (no leading zero), optionally ending in fixed digits.
 * Never 9 digits, so an account number can't be mistaken for a routing number.
 */
export function generateAccountNumber(label: string, endsWith?: string): string {
  const rng = createSeededRandom(`account:${label}`);
  const length = rng.int(10, 12);
  const suffix = endsWith ?? "";
  const body = `${rng.int(1, 9)}${rng.digits(length - 1 - suffix.length)}`;
  return `${body}${suffix}`;
}

export interface FictionalBank {
  name: string;
  routingNumber: string;
}

function bank(name: string): FictionalBank {
  return { name, routingNumber: generateRoutingNumber(name) };
}

export const BANKS = {
  larkspur: bank("Larkspur Commerce Bank"),
  tamarack: bank("Tamarack Federal Credit Union"),
  brindle: bank("Brindle Bay Bank"),
  oldMill: bank("Old Mill Savings Bank"),
  juniper: bank("Juniper Hollow Bank"),
  stillwater: bank("Stillwater Ridge Bank"),
  ashgrove: bank("Ashgrove National Bank"),
  fenwick: bank("Fenwick Valley Bank"),
} as const;

/** Banks that only appear on scam bills. */
export const SCAM_BANKS = {
  glasswing: bank("Glasswing Digital Bank"),
  mapleline: bank("Mapleline Direct Bank"),
  tidewell: bank("Tidewell Online Bank"),
  corvane: bank("Corvane Digital Bank"),
  sunmere: bank("Sunmere Online Bank"),
  quillfeather: bank("Quillfeather Bank"),
} as const;

export interface BankAccountSecret {
  bankName: string;
  routingNumber: string;
  /** Full number: only ever printed on bills, never written to vendors.json. */
  accountNumber: string;
}

export function scamAccount(label: string, scamBank: FictionalBank, endsWith?: string): BankAccountSecret {
  return {
    bankName: scamBank.name,
    routingNumber: scamBank.routingNumber,
    accountNumber: generateAccountNumber(`scam:${label}`, endsWith),
  };
}

// ---------------------------------------------------------------------------
// Catalogs
// ---------------------------------------------------------------------------

export interface CatalogItem {
  sku: string;
  /** As printed on POs and on the supplier's invoices. */
  description: string;
  unit: string;
  priceCents: number;
  /** Items per unit when the unit is a pack (case of 12, box of 10). */
  packSize?: number;
  /** What the supplier prints when it bills a pack's contents one by one. */
  eachDescription?: string;
}

function item(sku: string, description: string, unit: string, priceCents: number, pack?: { size: number; each: string }): CatalogItem {
  if (pack && priceCents % pack.size !== 0) {
    throw new Error(`${sku}: a pack of ${pack.size} at ${priceCents} cents doesn't split into whole cents.`);
  }
  return pack ? { sku, description, unit, priceCents, packSize: pack.size, eachDescription: pack.each } : { sku, description, unit, priceCents };
}

// ---------------------------------------------------------------------------
// Vendors
// ---------------------------------------------------------------------------

export type EmailVoice = "notice" | "personal" | "statement" | "minimal";

/** Which kind of bills a supplier sends. Drives past-bill generation. */
export type BillingPattern =
  | { kind: "po"; counterTicketsPerMonth: number }
  | { kind: "ridgeline-statements" }
  | { kind: "biweekly"; anchor: string }
  | { kind: "weekly"; weekday: number }
  | { kind: "monthly"; dayOfMonth: number }
  | { kind: "adhoc"; perMonth: number };

export interface VendorPrintStyle {
  layout: InvoiceLayout;
  accentHex: string;
  dateStyle: DateStyle;
  title: string;
  labels: { number: string; date: string; due: string; po: string };
  totalLabel: string;
  /** Null: no tax line is printed (tax: null in the extraction). */
  taxLabel: string | null;
  /** Sales tax on this supplier's bills (0 for job materials bought tax-exempt). */
  taxRate: number;
  subtotalPrinted: boolean;
  /** Prints the account on file in a remit-to block. */
  printsBankDetails: boolean;
  /** Bills packs (case of 12...) one item at a time: 72 ea at $17.00 instead of 6 cases at $204.00. */
  billsPacksAsEach: boolean;
  tagline: string | null;
  footerLines: string[];
  customerNumber: string | null;
  voice: EmailVoice;
  filenamePattern: "number" | "invoice-number" | "vendor-number";
}

export interface VendorProfile {
  id: string;
  name: string;
  /** Short form used in file names and casual email. */
  shortName: string;
  category: string;
  domain: string;
  /** The address bills normally come from. */
  billingFrom: { address: string; name: string };
  contact: { name: string; firstName: string; email: string; phone: string };
  streetLines: string[];
  remitAddress: string;
  termsDays: number;
  account: BankAccountSecret;
  numbering: { prefix: string; anchorDate: string; anchorNumber: number; perDay: number };
  style: VendorPrintStyle;
  catalog: CatalogItem[];
  billing: BillingPattern;
  /** No bills before this date (newer suppliers). */
  firstBillOn: string;
  /** Explicit usual range for suppliers billed without POs; otherwise computed from history. */
  usualRangeCents: { min: number; max: number } | null;
}

function vendorAccount(id: string, onFile: FictionalBank, endsWith?: string): BankAccountSecret {
  return { bankName: onFile.name, routingNumber: onFile.routingNumber, accountNumber: generateAccountNumber(`vendor:${id}`, endsWith) };
}

const RESALE_FOOTER = "Tax exempt: resale certificate on file.";

export const VENDORS: VendorProfile[] = [
  {
    id: "v-harbor",
    name: "Harbor Mechanical Supply",
    shortName: "Harbor",
    category: "HVAC equipment distributor",
    domain: "harbormech.example",
    billingFrom: { address: "ar@harbormech.example", name: "Harbor Mechanical Supply" },
    contact: { name: "Dana Whitfield", firstName: "Dana", email: "dana.whitfield@harbormech.example", phone: "555-0142" },
    streetLines: ["4410 Dockside Avenue", "Brayton, OH 43420"],
    remitAddress: "Harbor Mechanical Supply, PO Box 2290, Brayton, OH 43420",
    termsDays: 30,
    account: vendorAccount("v-harbor", BANKS.larkspur, "4471"),
    numbering: { prefix: "INV-HM-", anchorDate: "2026-12-08", anchorNumber: 20931, perDay: 9 },
    style: {
      layout: "classic",
      accentHex: "#0b4f6c",
      dateStyle: "us",
      title: "INVOICE",
      labels: { number: "Invoice no.", date: "Invoice date", due: "Due date", po: "PO number" },
      totalLabel: "Total due",
      taxLabel: "Sales tax",
      taxRate: 0,
      subtotalPrinted: true,
      printsBankDetails: true,
      billsPacksAsEach: false,
      tagline: "Heating and cooling equipment, parts and supplies",
      footerLines: ["Terms: Net 30. " + RESALE_FOOTER, "Thank you for your business."],
      customerNumber: "KC-0412",
      voice: "notice",
      filenamePattern: "number",
    },
    catalog: [
      item("HM-AC24", "AC condensing unit, 2 ton, 15.2 SEER2", "ea", 198500),
      item("HM-AC36", "AC condensing unit, 3 ton, 15.2 SEER2", "ea", 237500),
      item("HM-HP36", "Heat pump, 3 ton, 16 SEER2", "ea", 289000),
      item("HM-FUR60", "Gas furnace, 60k BTU, 96% AFUE", "ea", 142000),
      item("HM-FUR80", "Gas furnace, 80k BTU, 96% AFUE", "ea", 158000),
      item("HM-COIL36", "Evaporator coil, 3 ton, cased", "ea", 61200),
      item("HM-AH36", "Air handler, 3 ton, multi-position", "ea", 174000),
      item("HM-LS35", "Line set 3/8 x 3/4, 35 ft", "ea", 14200),
      item("HM-PAD32", "Equipment pad 32 x 32", "ea", 6400),
      item("HM-CPUMP", "Condensate pump, 1/30 HP", "ea", 9000),
    ],
    billing: { kind: "po", counterTicketsPerMonth: 4.5 },
    firstBillOn: "2025-11-01",
    usualRangeCents: null,
  },
  {
    id: "v-ridgeline",
    name: "Ridgeline Fleet Fuel",
    shortName: "Ridgeline",
    category: "fleet fuel cards",
    domain: "ridgelinefuel.example",
    billingFrom: { address: "billing@ridgelinefuel.example", name: "Ridgeline Fleet Fuel" },
    contact: { name: "Marcus Bell", firstName: "Marcus", email: "marcus.bell@ridgelinefuel.example", phone: "555-0117" },
    streetLines: ["900 Tanker Road", "Ashby Junction, OH 43311"],
    remitAddress: "Ridgeline Fleet Fuel, PO Box 6120, Ashby Junction, OH 43311",
    termsDays: 20,
    account: vendorAccount("v-ridgeline", BANKS.stillwater),
    numbering: { prefix: "RFF-", anchorDate: "2026-12-05", anchorNumber: 31207, perDay: 20 },
    style: {
      layout: "statement",
      accentHex: "#7a3e00",
      dateStyle: "short",
      title: "FLEET FUEL STATEMENT",
      labels: { number: "Statement no.", date: "Statement date", due: "Payment due", po: "PO" },
      totalLabel: "Amount due",
      taxLabel: null,
      taxRate: 0,
      subtotalPrinted: true,
      printsBankDetails: false,
      billsPacksAsEach: false,
      tagline: "Fleet fuel cards for trades and contractors",
      footerLines: ["Fuel taxes are included in the price per gallon.", "Pay by check to PO Box 6120, Ashby Junction, OH 43311."],
      customerNumber: "KC-77",
      voice: "statement",
      filenamePattern: "vendor-number",
    },
    catalog: [],
    billing: { kind: "ridgeline-statements" },
    firstBillOn: "2025-11-01",
    usualRangeCents: { min: 30000, max: 45000 },
  },
  {
    id: "v-metro",
    name: "Metro Sheet Metal",
    shortName: "Metro",
    category: "sheet metal and duct fittings",
    domain: "metrosheetmetal.example",
    billingFrom: { address: "accounts@metrosheetmetal.example", name: "Metro Sheet Metal" },
    contact: { name: "Priya Natarajan", firstName: "Priya", email: "priya@metrosheetmetal.example", phone: "555-0123" },
    streetLines: ["77 Foundry Row", "Linwood Falls, OH 44102"],
    remitAddress: "Metro Sheet Metal, 77 Foundry Row, Linwood Falls, OH 44102",
    termsDays: 30,
    account: vendorAccount("v-metro", BANKS.brindle),
    numbering: { prefix: "INV-MSM-", anchorDate: "2026-12-09", anchorNumber: 5520, perDay: 0.7 },
    style: {
      layout: "classic",
      accentHex: "#5b2a86",
      dateStyle: "us",
      title: "INVOICE",
      labels: { number: "Invoice #", date: "Date", due: "Due", po: "Customer PO" },
      totalLabel: "Balance due",
      taxLabel: "Tax",
      taxRate: 0,
      subtotalPrinted: true,
      printsBankDetails: false,
      billsPacksAsEach: true,
      tagline: "Fittings, duct and custom sheet metal",
      footerLines: ["Net 30. Make checks payable to Metro Sheet Metal.", RESALE_FOOTER],
      customerNumber: "KETTLE01",
      voice: "personal",
      filenamePattern: "invoice-number",
    },
    catalog: [
      item("MSM-EL6-C12", "6in galvanized elbow, case of 12", "case", 20400, { size: 12, each: "6in galvanized elbow" }),
      item("MSM-PIPE6", "6in x 5ft galvanized pipe", "ea", 1150),
      item("MSM-EL4-C12", "4in galvanized elbow, case of 12", "case", 13200, { size: 12, each: "4in galvanized elbow" }),
      item("MSM-BOOT-C10", "Register boot 4 x 10 x 6, case of 10", "case", 9850, { size: 10, each: "Register boot 4 x 10 x 6" }),
      item("MSM-TO8", "8in round takeoff with damper", "ea", 1475),
      item("MSM-PLN20", "Supply plenum 20 x 20 x 36", "ea", 8600),
      item("MSM-TAPE-C24", "Foil tape 2.5in x 60yd, case of 24", "case", 21000, { size: 24, each: "Foil tape 2.5in x 60yd" }),
      item("MSM-TRUNK8", "Trunk duct 8 x 16 x 5ft", "ea", 3880),
    ],
    billing: { kind: "po", counterTicketsPerMonth: 1.5 },
    firstBillOn: "2025-11-01",
    usualRangeCents: null,
  },
  {
    id: "v-allied",
    name: "Allied Supply Co.",
    shortName: "Allied",
    category: "HVAC parts and equipment",
    domain: "alliedsupply.example",
    billingFrom: { address: "invoices@alliedsupply.example", name: "Allied Supply Co." },
    contact: { name: "Greg Ostrowski", firstName: "Greg", email: "greg.ostrowski@alliedsupply.example", phone: "555-0131" },
    streetLines: ["1500 Commerce Parkway", "Harrow Point, OH 43615"],
    remitAddress: "Allied Supply Co., Dept. 88, Harrow Point, OH 43615",
    termsDays: 30,
    account: vendorAccount("v-allied", BANKS.larkspur),
    numbering: { prefix: "INV-AS-", anchorDate: "2026-12-07", anchorNumber: 88412, perDay: 14 },
    style: {
      layout: "band",
      accentHex: "#9a3412",
      dateStyle: "long",
      title: "INVOICE",
      labels: { number: "Invoice number", date: "Invoice date", due: "Payment due", po: "Your PO" },
      totalLabel: "Amount due",
      taxLabel: "Tax",
      taxRate: 0,
      subtotalPrinted: true,
      printsBankDetails: true,
      billsPacksAsEach: false,
      tagline: "Parts, equipment and same-day will call",
      footerLines: ["Payment terms: Net 30 from invoice date.", RESALE_FOOTER],
      customerNumber: "C-20417",
      voice: "notice",
      filenamePattern: "number",
    },
    catalog: [
      item("AS-HP48", "Heat pump condenser, 4 ton, 16 SEER2", "ea", 438500),
      item("AS-AH48", "Air handler, 4 ton, variable speed", "ea", 261500),
      item("AS-HKT10", "Heat kit, 10 kW", "ea", 40000),
      item("AS-LS50", "Line set 3/8 x 3/4, 50 ft", "ea", 18750),
      item("AS-PAD36", "Condenser pad 36 x 36", "ea", 9600),
      item("AS-DSC60", "Disconnect, 60A non-fused", "ea", 3950),
      item("AS-CT900", "Communicating thermostat", "ea", 64400),
      item("AS-MS12", "Ductless mini-split, 12k BTU, single zone", "ea", 136500),
      item("AS-MSLS", "Mini-split line set kit, 25 ft", "ea", 11800),
      item("AS-WALL", "Wall bracket for mini-split condenser", "ea", 6200),
    ],
    billing: { kind: "po", counterTicketsPerMonth: 5 },
    firstBillOn: "2025-11-01",
    usualRangeCents: null,
  },
  {
    id: "v-summit",
    name: "Summit Uniforms",
    shortName: "Summit",
    category: "uniform rental and laundry",
    domain: "summituniforms.example",
    billingFrom: { address: "billing@summituniforms.example", name: "Summit Uniforms" },
    contact: { name: "Leah Carver", firstName: "Leah", email: "leah.carver@summituniforms.example", phone: "555-0138" },
    streetLines: ["310 Laundry Lane", "Glenmoor, OH 43207"],
    remitAddress: "Summit Uniforms, PO Box 781, Glenmoor, OH 43207",
    termsDays: 15,
    account: vendorAccount("v-summit", BANKS.tamarack),
    numbering: { prefix: "INV-", anchorDate: "2026-11-05", anchorNumber: 7781, perDay: 1 },
    style: {
      layout: "band",
      accentHex: "#1e3a8a",
      dateStyle: "us",
      title: "INVOICE",
      labels: { number: "Invoice", date: "Date", due: "Due date", po: "PO" },
      totalLabel: "Total",
      taxLabel: "Tax",
      taxRate: 0,
      subtotalPrinted: true,
      printsBankDetails: false,
      billsPacksAsEach: false,
      tagline: "Uniform rental and shop laundry, every other Thursday",
      footerLines: ["Net 15. Mail checks to PO Box 781, Glenmoor, OH 43207."],
      customerNumber: "SU-3381",
      voice: "minimal",
      filenamePattern: "invoice-number",
    },
    catalog: [],
    billing: { kind: "biweekly", anchor: "2026-11-05" },
    firstBillOn: "2025-11-01",
    usualRangeCents: { min: 38000, max: 45000 },
  },
  {
    id: "v-pioneer",
    name: "Pioneer Refrigerant Supply",
    shortName: "Pioneer",
    category: "refrigerant and recovery supplies",
    domain: "pioneerrefrigerant.example",
    billingFrom: { address: "ar@pioneerrefrigerant.example", name: "Pioneer Refrigerant Supply" },
    contact: { name: "Sam Okafor", firstName: "Sam", email: "sam.okafor@pioneerrefrigerant.example", phone: "555-0156" },
    streetLines: ["62 Coldwater Drive", "Fallow Ridge, OH 44512"],
    remitAddress: "Pioneer Refrigerant Supply, 62 Coldwater Drive, Fallow Ridge, OH 44512",
    termsDays: 30,
    account: vendorAccount("v-pioneer", BANKS.oldMill),
    numbering: { prefix: "INV-PRS-", anchorDate: "2026-12-08", anchorNumber: 4410, perDay: 2.5 },
    style: {
      layout: "letterhead",
      accentHex: "#14532d",
      dateStyle: "long",
      title: "Invoice",
      labels: { number: "Invoice no.", date: "Date", due: "Due date", po: "Purchase order" },
      totalLabel: "Total due",
      taxLabel: "Sales tax",
      taxRate: 0,
      subtotalPrinted: true,
      printsBankDetails: true,
      billsPacksAsEach: true,
      tagline: "Refrigerants, recovery and cylinder exchange",
      footerLines: ["Net 30. Cylinder deposits are refunded on return.", RESALE_FOOTER],
      customerNumber: "KCH-118",
      voice: "personal",
      filenamePattern: "number",
    },
    catalog: [
      item("PRS-454B-25", "R-454B refrigerant, 25 lb cylinder", "ea", 46800),
      item("PRS-410A-25", "R-410A refrigerant, 25 lb cylinder", "ea", 31200),
      item("PRS-RCV50", "Recovery cylinder, 50 lb", "ea", 13900),
      item("PRS-N2-80", "Dry nitrogen, 80 cu ft cylinder exchange", "ea", 4100),
      item("PRS-FD38-B12", "Liquid line filter drier 3/8in, box of 12", "box", 19800, { size: 12, each: "Liquid line filter drier 3/8in" }),
    ],
    billing: { kind: "po", counterTicketsPerMonth: 1.5 },
    firstBillOn: "2025-11-01",
    usualRangeCents: null,
  },
  {
    id: "v-tallgrass",
    name: "Tallgrass Filter Supply",
    shortName: "Tallgrass",
    category: "air filters",
    domain: "tallgrassfilter.example",
    billingFrom: { address: "billing@tallgrassfilter.example", name: "Tallgrass Filter Supply" },
    contact: { name: "Jenna Morrow", firstName: "Jenna", email: "jenna.morrow@tallgrassfilter.example", phone: "555-0161" },
    streetLines: ["18 Prairie Mill Road", "Corbin Mill, OH 43725"],
    remitAddress: "Tallgrass Filter Supply, 18 Prairie Mill Road, Corbin Mill, OH 43725",
    termsDays: 30,
    account: vendorAccount("v-tallgrass", BANKS.juniper),
    numbering: { prefix: "TFS-", anchorDate: "2026-12-10", anchorNumber: 10457, perDay: 3 },
    style: {
      layout: "classic",
      accentHex: "#3f6212",
      dateStyle: "iso",
      title: "INVOICE",
      labels: { number: "Invoice", date: "Invoice date", due: "Due date", po: "PO #" },
      totalLabel: "Total due",
      taxLabel: null,
      taxRate: 0,
      subtotalPrinted: false,
      printsBankDetails: false,
      billsPacksAsEach: true,
      tagline: "Filters for maintenance agreements, by the each or by the case",
      footerLines: ["Terms Net 30. Checks to 18 Prairie Mill Road, Corbin Mill, OH 43725."],
      customerNumber: "KETTLE-HVAC",
      voice: "notice",
      filenamePattern: "invoice-number",
    },
    catalog: [
      item("TFS-16251-C12", "Pleated filter 16x25x1 MERV 8, case of 12", "case", 5400, { size: 12, each: "Pleated filter 16x25x1 MERV 8" }),
      item("TFS-20251-C12", "Pleated filter 20x25x1 MERV 8, case of 12", "case", 6000, { size: 12, each: "Pleated filter 20x25x1 MERV 8" }),
      item("TFS-14201-C12", "Pleated filter 14x20x1 MERV 8, case of 12", "case", 4920, { size: 12, each: "Pleated filter 14x20x1 MERV 8" }),
      item("TFS-16254", "Media filter 16x25x4 MERV 11", "ea", 2850),
      item("TFS-20255", "Media filter 20x25x5 MERV 13", "ea", 3600),
    ],
    billing: { kind: "po", counterTicketsPerMonth: 0.5 },
    firstBillOn: "2025-11-01",
    usualRangeCents: null,
  },
  {
    id: "v-bramblecrest",
    name: "Bramblecrest Electrical Supply",
    shortName: "Bramblecrest",
    category: "electrical supply",
    domain: "bramblecrestelectric.example",
    billingFrom: { address: "invoices@bramblecrestelectric.example", name: "Bramblecrest Electrical Supply" },
    contact: { name: "Luis Ferreira", firstName: "Luis", email: "luis.ferreira@bramblecrestelectric.example", phone: "555-0164" },
    streetLines: ["2205 Voltage Street", "Easton Flats, OH 43612"],
    remitAddress: "Bramblecrest Electrical Supply, PO Box 1188, Easton Flats, OH 43612",
    termsDays: 30,
    account: vendorAccount("v-bramblecrest", BANKS.ashgrove),
    numbering: { prefix: "BES-", anchorDate: "2026-12-08", anchorNumber: 41877, perDay: 6 },
    style: {
      layout: "band",
      accentHex: "#854d0e",
      dateStyle: "short",
      title: "INVOICE",
      labels: { number: "Invoice no.", date: "Date", due: "Due", po: "PO no." },
      totalLabel: "Total",
      taxLabel: "Sales tax",
      taxRate: 0,
      subtotalPrinted: true,
      printsBankDetails: false,
      billsPacksAsEach: false,
      tagline: "Wire, gear and controls for the trades",
      footerLines: ["Net 30. Remit to PO Box 1188, Easton Flats, OH 43612.", RESALE_FOOTER],
      customerNumber: "40311",
      voice: "minimal",
      filenamePattern: "number",
    },
    catalog: [
      item("BES-NM122", "12/2 NM-B wire, 250 ft roll", "roll", 11800),
      item("BES-DSC30F", "Fused disconnect, 30A", "ea", 4600),
      item("BES-WHIP34", "Whip 3/4in x 6ft", "ea", 1680),
      item("BES-BRK30", "30A double-pole breaker", "ea", 2150),
      item("BES-CONT30", "Contactor, 30A 2-pole", "ea", 1825),
      item("BES-CAP455", "Run capacitor 45/5 MFD", "ea", 1290),
    ],
    billing: { kind: "po", counterTicketsPerMonth: 2 },
    firstBillOn: "2025-11-01",
    usualRangeCents: null,
  },
  {
    id: "v-copperwick",
    name: "Copperwick Controls",
    shortName: "Copperwick",
    category: "thermostats and zoning controls",
    domain: "copperwickcontrols.example",
    billingFrom: { address: "billing@copperwickcontrols.example", name: "Copperwick Controls" },
    contact: { name: "Hannah Lindqvist", firstName: "Hannah", email: "hannah.lindqvist@copperwickcontrols.example", phone: "555-0168" },
    streetLines: ["540 Relay Court", "Marlow Heights, OH 44121"],
    remitAddress: "Copperwick Controls, 540 Relay Court, Marlow Heights, OH 44121",
    termsDays: 30,
    account: vendorAccount("v-copperwick", BANKS.juniper),
    numbering: { prefix: "CWC-", anchorDate: "2026-12-08", anchorNumber: 21093, perDay: 1.5 },
    style: {
      layout: "classic",
      accentHex: "#7c2d12",
      dateStyle: "dmy",
      title: "INVOICE",
      labels: { number: "Invoice no.", date: "Invoice date", due: "Due date", po: "PO reference" },
      totalLabel: "Amount due",
      taxLabel: "Tax",
      taxRate: 0,
      subtotalPrinted: true,
      printsBankDetails: false,
      billsPacksAsEach: false,
      tagline: "Thermostats, zoning and controls",
      footerLines: ["Net 30. Checks payable to Copperwick Controls.", RESALE_FOOTER],
      customerNumber: "KC-HVAC-2",
      voice: "personal",
      filenamePattern: "vendor-number",
    },
    catalog: [
      item("CWC-T400", "Programmable thermostat, 7-day", "ea", 9600),
      item("CWC-T900W", "Wi-Fi thermostat, model T900W", "ea", 16800),
      item("CWC-ZP3", "Zone panel, 3 zone", "ea", 41200),
      item("CWC-ZD8", "Zone damper, 8in round", "ea", 11800),
      item("CWC-RS", "Remote temperature sensor", "ea", 3850),
    ],
    billing: { kind: "po", counterTicketsPerMonth: 1 },
    firstBillOn: "2026-06-01",
    usualRangeCents: null,
  },
  {
    id: "v-quarrylane",
    name: "Quarry Lane Pipe & Valve",
    shortName: "Quarry Lane",
    category: "gas pipe, valves and fittings",
    domain: "quarrylanepipe.example",
    billingFrom: { address: "billing@quarrylanepipe.example", name: "Quarry Lane Pipe & Valve" },
    contact: { name: "Tom Brennan", firstName: "Tom", email: "tom.brennan@quarrylanepipe.example", phone: "555-0172" },
    streetLines: ["9 Quarry Lane", "Pike Hollow, OH 43832"],
    remitAddress: "Quarry Lane Pipe & Valve, 9 Quarry Lane, Pike Hollow, OH 43832",
    termsDays: 30,
    account: vendorAccount("v-quarrylane", BANKS.brindle),
    numbering: { prefix: "QL-", anchorDate: "2026-12-07", anchorNumber: 30318, perDay: 2 },
    style: {
      layout: "letterhead",
      accentHex: "#374151",
      dateStyle: "us",
      title: "INVOICE",
      labels: { number: "Invoice no.", date: "Date", due: "Due date", po: "PO" },
      totalLabel: "Invoice total",
      taxLabel: "Tax",
      taxRate: 0,
      subtotalPrinted: true,
      printsBankDetails: false,
      billsPacksAsEach: false,
      tagline: "Gas pipe, valves and fittings",
      footerLines: ["Net 30. Please write the invoice number on your check.", RESALE_FOOTER],
      customerNumber: "KCHA",
      voice: "personal",
      filenamePattern: "invoice-number",
    },
    catalog: [
      item("QLP-BLK34", "3/4in black iron pipe, 21 ft", "ea", 3840),
      item("QLP-CSST34", "3/4in CSST gas line, 50 ft", "ea", 21200),
      item("QLP-BV34", "3/4in gas ball valve", "ea", 1460),
      item("QLP-FLEX48", "Appliance gas connector, 48in", "ea", 2280),
      item("QLP-SDT34", "Sediment trap kit, 3/4in", "ea", 1120),
      item("QLP-FIT-B25", "3/4in black iron fittings, box of 25", "box", 4750, { size: 25, each: "3/4in black iron fitting" }),
    ],
    billing: { kind: "po", counterTicketsPerMonth: 1.5 },
    firstBillOn: "2025-11-01",
    usualRangeCents: null,
  },
  {
    id: "v-sablecrest",
    name: "Sablecrest Insulation Supply",
    shortName: "Sablecrest",
    category: "duct and pipe insulation",
    domain: "sablecrestinsulation.example",
    billingFrom: { address: "ivy.chen@sablecrestinsulation.example", name: "Ivy Chen" },
    contact: { name: "Ivy Chen", firstName: "Ivy", email: "ivy.chen@sablecrestinsulation.example", phone: "555-0175" },
    streetLines: ["71 Batten Way", "Easton Flats, OH 43612"],
    remitAddress: "Sablecrest Insulation Supply, 71 Batten Way, Easton Flats, OH 43612",
    termsDays: 30,
    account: vendorAccount("v-sablecrest", BANKS.oldMill),
    numbering: { prefix: "SIS-", anchorDate: "2026-12-09", anchorNumber: 7720, perDay: 1 },
    style: {
      layout: "band",
      accentHex: "#155e75",
      dateStyle: "us",
      title: "INVOICE",
      labels: { number: "Invoice #", date: "Invoice date", due: "Due date", po: "Customer PO" },
      totalLabel: "Total due",
      taxLabel: null,
      taxRate: 0,
      subtotalPrinted: true,
      printsBankDetails: false,
      billsPacksAsEach: false,
      tagline: "Flex duct, duct wrap and pipe insulation",
      footerLines: ["Net 30. Thank you!"],
      customerNumber: "KC-09",
      voice: "personal",
      filenamePattern: "vendor-number",
    },
    catalog: [
      item("SIS-FD8", "Insulated flex duct 8in x 25ft, R8", "ea", 6450),
      item("SIS-FD6", "Insulated flex duct 6in x 25ft, R8", "ea", 5200),
      item("SIS-WRAP6", "Duct wrap R6, 75 sq ft roll", "roll", 4100),
      item("SIS-PI78-B30", "Pipe insulation 7/8in x 6ft, box of 30", "box", 9600, { size: 30, each: "Pipe insulation 7/8in x 6ft" }),
    ],
    billing: { kind: "po", counterTicketsPerMonth: 1 },
    firstBillOn: "2026-04-01",
    usualRangeCents: null,
  },
  {
    id: "v-windlass",
    name: "Windlass Crane & Rigging",
    shortName: "Windlass",
    category: "crane and rigging service",
    domain: "windlasscrane.example",
    billingFrom: { address: "office@windlasscrane.example", name: "Windlass Crane & Rigging" },
    contact: { name: "Bo Jansen", firstName: "Bo", email: "bo.jansen@windlasscrane.example", phone: "555-0179" },
    streetLines: ["3 Boom Yard Road", "Harrow Point, OH 43615"],
    remitAddress: "Windlass Crane & Rigging, 3 Boom Yard Road, Harrow Point, OH 43615",
    termsDays: 15,
    account: vendorAccount("v-windlass", BANKS.fenwick),
    numbering: { prefix: "W-", anchorDate: "2026-12-09", anchorNumber: 1187, perDay: 0.3 },
    style: {
      layout: "letterhead",
      accentHex: "#1f2937",
      dateStyle: "long",
      title: "Service Invoice",
      labels: { number: "Invoice no.", date: "Date of invoice", due: "Payment due", po: "Customer PO" },
      totalLabel: "Total due",
      taxLabel: null,
      taxRate: 0,
      subtotalPrinted: true,
      printsBankDetails: false,
      billsPacksAsEach: false,
      tagline: "Rooftop unit sets, crane and rigging crews",
      footerLines: ["Net 15. Crane time is billed in hours on site."],
      customerNumber: null,
      voice: "personal",
      filenamePattern: "invoice-number",
    },
    catalog: [
      item("WCR-CRANE35", "35-ton crane with operator", "hr", 24500),
      item("WCR-RIGGER", "Rigger", "hr", 9500),
      item("WCR-MOB", "Mobilization and travel", "ea", 35000),
    ],
    billing: { kind: "po", counterTicketsPerMonth: 0 },
    firstBillOn: "2026-05-01",
    usualRangeCents: null,
  },
  {
    id: "v-lakemont",
    name: "Lakemont Motor & Blower",
    shortName: "Lakemont",
    category: "motors and blower parts",
    domain: "lakemontmotor.example",
    billingFrom: { address: "accounts@lakemontmotor.example", name: "Lakemont Motor & Blower" },
    contact: { name: "Ray Dimitriou", firstName: "Ray", email: "ray.dimitriou@lakemontmotor.example", phone: "555-0183" },
    streetLines: ["1290 Armature Drive", "Marlow Heights, OH 44121"],
    remitAddress: "Lakemont Motor & Blower, 1290 Armature Drive, Marlow Heights, OH 44121",
    termsDays: 30,
    account: vendorAccount("v-lakemont", BANKS.ashgrove),
    numbering: { prefix: "LMB-", anchorDate: "2026-12-09", anchorNumber: 60421, perDay: 4 },
    style: {
      layout: "classic",
      accentHex: "#831843",
      dateStyle: "short",
      title: "INVOICE",
      labels: { number: "Invoice", date: "Date", due: "Due date", po: "PO" },
      totalLabel: "Total due",
      taxLabel: "Tax",
      taxRate: 0,
      subtotalPrinted: true,
      printsBankDetails: true,
      billsPacksAsEach: false,
      tagline: "Motors, blowers and capacitors",
      footerLines: ["Net 30. " + RESALE_FOOTER],
      customerNumber: "KC-5521",
      voice: "notice",
      filenamePattern: "number",
    },
    catalog: [
      item("LMB-ECM12", "ECM blower motor, 1/2 HP", "ea", 28600),
      item("LMB-IND", "Inducer motor assembly", "ea", 21400),
      item("LMB-CFM14", "Condenser fan motor, 1/4 HP", "ea", 11850),
      item("LMB-BW108", "Blower wheel 10 x 8", "ea", 7400),
      item("LMB-CAP10-B10", "Motor run capacitor 10 MFD, box of 10", "box", 6400, { size: 10, each: "Motor run capacitor 10 MFD" }),
    ],
    billing: { kind: "po", counterTicketsPerMonth: 1.5 },
    firstBillOn: "2025-11-01",
    usualRangeCents: null,
  },
  {
    id: "v-fernhill",
    name: "Fernhill Tool & Fastener",
    shortName: "Fernhill",
    category: "tools and fasteners",
    domain: "fernhilltool.example",
    billingFrom: { address: "counter@fernhilltool.example", name: "Fernhill Tool & Fastener" },
    contact: { name: "Ana Ruiz", firstName: "Ana", email: "ana.ruiz@fernhilltool.example", phone: "555-0114" },
    streetLines: ["455 Anvil Street", "Brayton, OH 43420"],
    remitAddress: "Fernhill Tool & Fastener, 455 Anvil Street, Brayton, OH 43420",
    termsDays: 30,
    account: vendorAccount("v-fernhill", BANKS.brindle),
    numbering: { prefix: "FTF-", anchorDate: "2026-12-10", anchorNumber: 77031, perDay: 10 },
    style: {
      layout: "ticket",
      accentHex: "#1f2937",
      dateStyle: "us",
      title: "SALES INVOICE",
      labels: { number: "Invoice", date: "Date", due: "Due", po: "PO" },
      totalLabel: "TOTAL",
      taxLabel: "Sales tax 7.25%",
      taxRate: 0.0725,
      subtotalPrinted: true,
      printsBankDetails: false,
      billsPacksAsEach: false,
      tagline: null,
      footerLines: ["Charge account terms: Net 30."],
      customerNumber: "KETTLE",
      voice: "minimal",
      filenamePattern: "invoice-number",
    },
    catalog: [
      item("FTF-SCR10", "Self-drilling screws #10 x 3/4in, box of 500", "box", 2460),
      item("FTF-STEP", "Step drill bit set", "ea", 5800),
      item("FTF-ANC38", "Concrete anchors 3/8in, box of 50", "box", 3140),
      item("FTF-BAT5", "Cordless drill battery, 5.0 Ah", "ea", 11900),
      item("FTF-DSEAL", "Duct seal compound, 1 lb", "ea", 685),
      item("FTF-RECIP", "Reciprocating saw blades, pack of 10", "pack", 2750),
      item("FTF-STRUT", "Strut channel 1-5/8in x 10ft", "ea", 3490),
      item("FTF-HEXSET", "Hex driver bit set", "ea", 2240),
    ],
    billing: { kind: "adhoc", perMonth: 2 },
    firstBillOn: "2025-11-01",
    usualRangeCents: { min: 6000, max: 48000 },
  },
  {
    id: "v-northgate",
    name: "Northgate Lift Rental",
    shortName: "Northgate",
    category: "lift and equipment rental",
    domain: "northgatelift.example",
    billingFrom: { address: "rentals@northgatelift.example", name: "Northgate Lift Rental" },
    contact: { name: "Cole Whitaker", firstName: "Cole", email: "cole.whitaker@northgatelift.example", phone: "555-0119" },
    streetLines: ["88 Hoist Avenue", "Glenmoor, OH 43207"],
    remitAddress: "Northgate Lift Rental, 88 Hoist Avenue, Glenmoor, OH 43207",
    termsDays: 15,
    account: vendorAccount("v-northgate", BANKS.ashgrove),
    numbering: { prefix: "NLR-", anchorDate: "2026-12-10", anchorNumber: 9045, perDay: 2 },
    style: {
      layout: "band",
      accentHex: "#0f766e",
      dateStyle: "us",
      title: "RENTAL INVOICE",
      labels: { number: "Invoice no.", date: "Invoice date", due: "Due date", po: "PO" },
      totalLabel: "Amount due",
      taxLabel: "Sales tax 7.25%",
      taxRate: 0.0725,
      subtotalPrinted: true,
      printsBankDetails: false,
      billsPacksAsEach: false,
      tagline: "Scissor lifts and material lifts, delivered",
      footerLines: ["Net 15. Rental days include delivery day."],
      customerNumber: "NG-1460",
      voice: "notice",
      filenamePattern: "invoice-number",
    },
    catalog: [],
    billing: { kind: "adhoc", perMonth: 1.5 },
    firstBillOn: "2025-11-01",
    usualRangeCents: { min: 25000, max: 48000 },
  },
  {
    id: "v-oakhurst",
    name: "Oakhurst Fleet Service",
    shortName: "Oakhurst",
    category: "truck maintenance and repair",
    domain: "oakhurstfleet.example",
    billingFrom: { address: "service@oakhurstfleet.example", name: "Oakhurst Fleet Service" },
    contact: { name: "Mel Duarte", firstName: "Mel", email: "mel.duarte@oakhurstfleet.example", phone: "555-0126" },
    streetLines: ["640 Lube Lane", "Ashby Junction, OH 43311"],
    remitAddress: "Oakhurst Fleet Service, 640 Lube Lane, Ashby Junction, OH 43311",
    termsDays: 15,
    account: vendorAccount("v-oakhurst", BANKS.fenwick),
    numbering: { prefix: "RO-", anchorDate: "2026-12-10", anchorNumber: 55102, perDay: 3 },
    style: {
      layout: "ticket",
      accentHex: "#7f1d1d",
      dateStyle: "us",
      title: "REPAIR ORDER",
      labels: { number: "RO number", date: "Date", due: "Due", po: "PO" },
      totalLabel: "TOTAL DUE",
      taxLabel: null,
      taxRate: 0,
      subtotalPrinted: true,
      printsBankDetails: false,
      billsPacksAsEach: false,
      tagline: null,
      footerLines: ["Parts prices include tax. Net 15."],
      customerNumber: "FLEET-KC",
      voice: "personal",
      filenamePattern: "invoice-number",
    },
    catalog: [],
    billing: { kind: "adhoc", perMonth: 2.5 },
    firstBillOn: "2025-11-01",
    usualRangeCents: null,
  },
  {
    id: "v-bluestem",
    name: "Bluestem Disposal",
    shortName: "Bluestem",
    category: "scrap and job-site waste hauling",
    domain: "bluestemdisposal.example",
    billingFrom: { address: "billing@bluestemdisposal.example", name: "Bluestem Disposal" },
    contact: { name: "Frank Moretti", firstName: "Frank", email: "frank.moretti@bluestemdisposal.example", phone: "555-0129" },
    streetLines: ["12 Transfer Station Road", "Pike Hollow, OH 43832"],
    remitAddress: "Bluestem Disposal, PO Box 455, Pike Hollow, OH 43832",
    termsDays: 15,
    account: vendorAccount("v-bluestem", BANKS.tamarack),
    numbering: { prefix: "BD-", anchorDate: "2026-12-07", anchorNumber: 15520, perDay: 4 },
    style: {
      layout: "ticket",
      accentHex: "#365314",
      dateStyle: "iso",
      title: "SERVICE INVOICE",
      labels: { number: "Invoice", date: "Service date", due: "Due", po: "PO" },
      totalLabel: "Amount due",
      taxLabel: null,
      taxRate: 0,
      subtotalPrinted: false,
      printsBankDetails: false,
      billsPacksAsEach: false,
      tagline: null,
      footerLines: ["Weekly scrap and job-site waste pickup. Net 15.", "Checks to PO Box 455, Pike Hollow, OH 43832."],
      customerNumber: "BL-220",
      voice: "minimal",
      filenamePattern: "invoice-number",
    },
    catalog: [],
    billing: { kind: "weekly", weekday: 1 },
    firstBillOn: "2025-11-01",
    usualRangeCents: { min: 18000, max: 26000 },
  },
  {
    id: "v-silverbirch",
    name: "Silverbirch Office Supply",
    shortName: "Silverbirch",
    category: "office supplies",
    domain: "silverbirchoffice.example",
    billingFrom: { address: "orders@silverbirchoffice.example", name: "Silverbirch Office Supply" },
    contact: { name: "Joy Patterson", firstName: "Joy", email: "joy.patterson@silverbirchoffice.example", phone: "555-0134" },
    streetLines: ["200 Paperwhite Plaza", "Linwood Falls, OH 44102"],
    remitAddress: "Silverbirch Office Supply, 200 Paperwhite Plaza, Linwood Falls, OH 44102",
    termsDays: 30,
    account: vendorAccount("v-silverbirch", BANKS.fenwick),
    numbering: { prefix: "SB-", anchorDate: "2026-12-09", anchorNumber: 33107, perDay: 8 },
    style: {
      layout: "classic",
      accentHex: "#334155",
      dateStyle: "long",
      title: "INVOICE",
      labels: { number: "Invoice no.", date: "Order date", due: "Due date", po: "PO" },
      totalLabel: "Total",
      taxLabel: "Sales tax (7.25%)",
      taxRate: 0.0725,
      subtotalPrinted: true,
      printsBankDetails: false,
      billsPacksAsEach: false,
      tagline: "Office supplies delivered next business day",
      footerLines: ["Net 30. Thank you for your order."],
      customerNumber: "SB-KC-31",
      voice: "notice",
      filenamePattern: "invoice-number",
    },
    catalog: [
      item("SB-PAPER", "Copy paper 8.5 x 11, case of 10 reams", "case", 5299),
      item("SB-TONER", "Toner cartridge, black, high yield", "ea", 8950),
      item("SB-FOLD", "File folders, letter, box of 100", "box", 1875),
      item("SB-PENS", "Ballpoint pens, box of 12", "box", 640),
      item("SB-ENV", "Window envelopes, box of 500", "box", 3420),
      item("SB-LABEL", "Shipping labels 4 x 6, pack of 250", "pack", 2780),
      item("SB-MARK", "Dry-erase markers, pack of 8", "pack", 1125),
    ],
    billing: { kind: "adhoc", perMonth: 1.5 },
    firstBillOn: "2025-11-01",
    usualRangeCents: { min: 4000, max: 35000 },
  },
  {
    id: "v-kestrel",
    name: "Kestrel Line Communications",
    shortName: "Kestrel",
    category: "business phone and internet",
    domain: "kestrelline.example",
    billingFrom: { address: "billing@kestrelline.example", name: "Kestrel Line Communications" },
    contact: { name: "Nora Fitch", firstName: "Nora", email: "nora.fitch@kestrelline.example", phone: "555-0145" },
    streetLines: ["1 Signal Hill Drive", "Harrow Point, OH 43615"],
    remitAddress: "Kestrel Line Communications, PO Box 3020, Harrow Point, OH 43615",
    termsDays: 20,
    account: vendorAccount("v-kestrel", BANKS.stillwater),
    numbering: { prefix: "K-", anchorDate: "2026-12-01", anchorNumber: 48870, perDay: 20 },
    style: {
      layout: "statement",
      accentHex: "#4c1d95",
      dateStyle: "short",
      title: "BUSINESS SERVICE BILL",
      labels: { number: "Bill number", date: "Bill date", due: "Due date", po: "PO" },
      totalLabel: "Total due",
      taxLabel: "Taxes and fees",
      taxRate: 0.0915,
      subtotalPrinted: true,
      printsBankDetails: false,
      billsPacksAsEach: false,
      tagline: "Business fiber and hosted phones",
      footerLines: ["Pay by check to PO Box 3020, Harrow Point, OH 43615."],
      customerNumber: "KL-88213",
      voice: "statement",
      filenamePattern: "vendor-number",
    },
    catalog: [],
    billing: { kind: "monthly", dayOfMonth: 1 },
    firstBillOn: "2025-11-01",
    usualRangeCents: { min: 28000, max: 33000 },
  },
  {
    id: "v-tinwhistle",
    name: "Tinwhistle Field Software",
    shortName: "Tinwhistle",
    category: "dispatch and scheduling software",
    domain: "tinwhistlesoftware.example",
    billingFrom: { address: "billing@tinwhistlesoftware.example", name: "Tinwhistle Field Software" },
    contact: { name: "Owen Park", firstName: "Owen", email: "owen.park@tinwhistlesoftware.example", phone: "555-0148" },
    streetLines: ["600 Market Street, Suite 4", "Brayton, OH 43420"],
    remitAddress: "Tinwhistle Field Software, 600 Market Street, Suite 4, Brayton, OH 43420",
    termsDays: 15,
    account: vendorAccount("v-tinwhistle", BANKS.stillwater),
    numbering: { prefix: "TWS-", anchorDate: "2026-12-10", anchorNumber: 8812, perDay: 3 },
    style: {
      layout: "band",
      accentHex: "#6d28d9",
      dateStyle: "long",
      title: "INVOICE",
      labels: { number: "Invoice", date: "Issued", due: "Due", po: "PO" },
      totalLabel: "Total due",
      taxLabel: "Sales tax",
      taxRate: 0,
      subtotalPrinted: true,
      printsBankDetails: false,
      billsPacksAsEach: false,
      tagline: "Dispatch, scheduling and invoicing for field crews",
      footerLines: ["Monthly subscription, billed on the 10th. Net 15."],
      customerNumber: "TW-KETTLE",
      voice: "notice",
      filenamePattern: "vendor-number",
    },
    catalog: [],
    billing: { kind: "monthly", dayOfMonth: 10 },
    firstBillOn: "2026-03-01",
    usualRangeCents: { min: 34000, max: 36000 },
  },
  {
    id: "v-gristmill",
    name: "Gristmill Print Shop",
    shortName: "Gristmill",
    category: "printing and marketing materials",
    domain: "gristmillprint.example",
    billingFrom: { address: "rosa@gristmillprint.example", name: "Rosa Lindgren" },
    contact: { name: "Rosa Lindgren", firstName: "Rosa", email: "rosa@gristmillprint.example", phone: "555-0151" },
    streetLines: ["14 Press Street", "Corbin Mill, OH 43725"],
    remitAddress: "Gristmill Print Shop, 14 Press Street, Corbin Mill, OH 43725",
    termsDays: 30,
    account: vendorAccount("v-gristmill", BANKS.juniper),
    numbering: { prefix: "GP-", anchorDate: "2026-12-08", anchorNumber: 1288, perDay: 0.4 },
    style: {
      layout: "letterhead",
      accentHex: "#92400e",
      dateStyle: "long",
      title: "Invoice",
      labels: { number: "Invoice no.", date: "Date", due: "Due", po: "PO" },
      totalLabel: "Total",
      taxLabel: "Sales tax",
      taxRate: 0.0725,
      subtotalPrinted: true,
      printsBankDetails: false,
      billsPacksAsEach: false,
      tagline: "Door hangers, forms, signs and truck magnets",
      footerLines: ["Net 30. Proofs approved by email are final."],
      customerNumber: null,
      voice: "personal",
      filenamePattern: "invoice-number",
    },
    catalog: [
      item("GP-HANG", "Door hangers, full color (1000)", "ea", 18900),
      item("GP-FORM", "Service agreement forms, 2-part (500)", "ea", 14200),
      item("GP-CARDS", "Business cards (500)", "ea", 4800),
      item("GP-MAG", "Truck door magnets, pair", "ea", 9600),
      item("GP-SIGN", "Yard signs 18 x 24 (25)", "ea", 21000),
      item("GP-BOOKS", "Invoice books, 3-part (10 books)", "ea", 11800),
    ],
    billing: { kind: "adhoc", perMonth: 1 },
    firstBillOn: "2025-11-01",
    usualRangeCents: { min: 12000, max: 48000 },
  },
  {
    id: "v-hollowbrook",
    name: "Hollowbrook Safety Supply",
    shortName: "Hollowbrook",
    category: "safety gear",
    domain: "hollowbrooksafety.example",
    billingFrom: { address: "ar@hollowbrooksafety.example", name: "Hollowbrook Safety Supply" },
    contact: { name: "Dev Mehta", firstName: "Dev", email: "dev.mehta@hollowbrooksafety.example", phone: "555-0153" },
    streetLines: ["301 Hardhat Road", "Fallow Ridge, OH 44512"],
    remitAddress: "Hollowbrook Safety Supply, 301 Hardhat Road, Fallow Ridge, OH 44512",
    termsDays: 30,
    account: vendorAccount("v-hollowbrook", BANKS.fenwick),
    numbering: { prefix: "HSS-", anchorDate: "2026-12-09", anchorNumber: 4021, perDay: 0.8 },
    style: {
      layout: "classic",
      accentHex: "#9a3412",
      dateStyle: "us",
      title: "INVOICE",
      labels: { number: "Invoice no.", date: "Invoice date", due: "Due date", po: "PO" },
      totalLabel: "Total due",
      taxLabel: "Sales tax",
      taxRate: 0.0725,
      subtotalPrinted: true,
      printsBankDetails: false,
      billsPacksAsEach: false,
      tagline: "Gloves, eyewear, respirators and first aid",
      footerLines: ["Net 30. Thank you for keeping your crew safe."],
      customerNumber: "HB-7731",
      voice: "minimal",
      filenamePattern: "invoice-number",
    },
    catalog: [
      item("HSS-GLOVE", "Cut-resistant gloves, dozen", "dozen", 6480),
      item("HSS-GLASS", "Safety glasses, clear, box of 12", "box", 3840),
      item("HSS-N95", "N95 respirators, box of 20", "box", 2995),
      item("HSS-VEST", "Hi-vis vest, class 2", "ea", 1250),
      item("HSS-HAT", "Hard hat, type 1", "ea", 1890),
      item("HSS-FAID", "First aid kit refill", "ea", 4600),
      item("HSS-PLUG", "Ear plugs, box of 200", "box", 3625),
    ],
    billing: { kind: "adhoc", perMonth: 1.25 },
    firstBillOn: "2025-11-01",
    usualRangeCents: { min: 9000, max: 45000 },
  },
];

export function vendorProfile(id: string): VendorProfile {
  const vendor = VENDORS.find((v) => v.id === id);
  if (!vendor) throw new Error(`Unknown vendor ${id}`);
  return vendor;
}

export function catalogItem(vendor: VendorProfile, sku: string): CatalogItem {
  const found = vendor.catalog.find((c) => c.sku === sku);
  if (!found) throw new Error(`${vendor.id} has no catalog item ${sku}`);
  return found;
}
