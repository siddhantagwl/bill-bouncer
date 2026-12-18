/**
 * What each supplier's bills contain when they are not tied to a purchase order: fuel
 * statements, uniform service, phone bills, counter tickets... The same models produce the
 * 12-month payment history (amounts only are stored) and the printed lines of eval bills, so a
 * supplier's new bill looks like its old ones.
 */
import { addDays } from "./calendar";
import { formatInvoiceDate, makeInvoiceLine, sumInvoiceLines, type InvoiceLine } from "@/lib/seed/invoice-document";
import type { SeededRandom } from "./prng";
import { catalogItem, type CatalogItem, type VendorProfile } from "./world";

export interface PrintedCharges {
  lines: InvoiceLine[];
  /** Null: no tax line printed. */
  tax: { label: string; cents: number } | null;
  /** Extra header rows such as the statement period. */
  meta: { label: string; value: string }[];
}

export function totalOfCharges(charges: PrintedCharges): number {
  return sumInvoiceLines(charges.lines) + (charges.tax?.cents ?? 0);
}

/** Tax as this supplier prints it: a rate, a $0.00 line (tax-exempt job materials), or no line. */
export function taxFor(vendor: VendorProfile, subtotalCents: number): PrintedCharges["tax"] {
  if (vendor.style.taxLabel === null) return null;
  return { label: vendor.style.taxLabel, cents: Math.round(subtotalCents * vendor.style.taxRate) };
}

function withTax(vendor: VendorProfile, lines: InvoiceLine[], meta: PrintedCharges["meta"] = []): PrintedCharges {
  return { lines, tax: taxFor(vendor, sumInvoiceLines(lines)), meta };
}

function monthRangeLabel(firstDay: string, lastDay: string, vendor: VendorProfile): string {
  return `${formatInvoiceDate(firstDay, vendor.style.dateStyle)} - ${formatInvoiceDate(lastDay, vendor.style.dateStyle)}`;
}

function previousMonthBounds(statementDate: string): { first: string; last: string } {
  const [year, month] = statementDate.split("-").map(Number);
  const prevYear = month === 1 ? year - 1 : year;
  const prevMonth = month === 1 ? 12 : month - 1;
  const first = `${prevYear}-${String(prevMonth).padStart(2, "0")}-01`;
  const last = addDays(`${year}-${String(month).padStart(2, "0")}-01`, -1);
  return { first, last };
}

export type RidgelineProgram = "vans" | "trucks";

const RIDGELINE_VEHICLES: Record<RidgelineProgram, { name: string; fuel: "unleaded" | "diesel" }[]> = {
  vans: [
    { name: "Van 1", fuel: "unleaded" },
    { name: "Van 2", fuel: "unleaded" },
    { name: "Van 3", fuel: "diesel" },
  ],
  trucks: [
    { name: "Truck 4", fuel: "diesel" },
    { name: "Truck 5", fuel: "unleaded" },
    { name: "Truck 6", fuel: "unleaded" },
  ],
};

/** A monthly fuel-card statement for one card group. Gallons x a whole-dime price = whole cents. */
export function ridgelineStatementCharges(vendor: VendorProfile, rng: SeededRandom, statementDate: string, program: RidgelineProgram): PrintedCharges {
  const lines = RIDGELINE_VEHICLES[program].map((vehicle) => {
    const gallons = rng.int(300, 460) / 10;
    const pricePerGallon = vehicle.fuel === "diesel" ? rng.pick([350, 360, 370, 380]) : rng.pick([310, 320, 330, 340]);
    return makeInvoiceLine(`${vehicle.name} - ${vehicle.fuel}`, gallons, "gal", pricePerGallon);
  });
  const period = previousMonthBounds(statementDate);
  return withTax(vendor, lines, [
    { label: "Card group", value: program === "vans" ? "Service vans" : "Install trucks" },
    { label: "Period", value: monthRangeLabel(period.first, period.last, vendor) },
  ]);
}

/** Bill-05's original: 70 shirts, 42 pants, towels and mats = $412.50. */
export function summitServiceCharges(vendor: VendorProfile, rng: SeededRandom, fixed?: { shirts: number; pants: number }): PrintedCharges {
  const shirts = fixed?.shirts ?? rng.int(60, 78);
  const pants = fixed?.pants ?? rng.int(36, 46);
  return withTax(vendor, [
    makeInvoiceLine("Shirt rental and laundry", shirts, "ea", 275),
    makeInvoiceLine("Pants rental and laundry", pants, "ea", 350),
    makeInvoiceLine("Shop towel service", 1, "ea", 3800),
    makeInvoiceLine("Floor mat service", 1, "ea", 3500),
  ]);
}

export function kestrelMonthlyCharges(vendor: VendorProfile, rng: SeededRandom, billDate: string): PrintedCharges {
  const [year, month] = billDate.split("-").map(Number);
  const first = `${year}-${String(month).padStart(2, "0")}-01`;
  const nextMonthFirst = month === 12 ? `${year + 1}-01-01` : `${year}-${String(month + 1).padStart(2, "0")}-01`;
  return withTax(
    vendor,
    [
      makeInvoiceLine("Business fiber internet, 500 Mbps", 1, "month", 18900),
      makeInvoiceLine("Hosted voice lines", 6, "line", 1400),
      makeInvoiceLine("Long distance and toll-free usage", 1, "ea", rng.int(400, 2200)),
    ],
    [{ label: "Service period", value: monthRangeLabel(first, addDays(nextMonthFirst, -1), vendor) }],
  );
}

export function tinwhistleMonthlyCharges(vendor: VendorProfile, rng: SeededRandom, billDate: string): PrintedCharges {
  return withTax(
    vendor,
    [
      makeInvoiceLine("Pro plan, technician seat", 10, "seat", 2900),
      makeInvoiceLine("Office seat", 2, "seat", 1900),
      makeInvoiceLine("Text message reminders", rng.int(600, 1500), "msg", 2),
    ],
    [{ label: "Billing period", value: monthRangeLabel(billDate, addDays(billDate, 29), vendor) }],
  );
}

export function bluestemPickupCharges(vendor: VendorProfile, rng: SeededRandom): PrintedCharges {
  const base = 17200;
  const lines = [
    makeInvoiceLine("Scrap metal and job-site waste pickup", 1, "pickup", base),
    makeInvoiceLine("Fuel surcharge", 1, "ea", Math.round((base * rng.int(55, 75)) / 1000)),
  ];
  const overweight = rng.int(0, 7);
  if (overweight > 0) lines.push(makeInvoiceLine("Overweight, per 100 lb", overweight, "ea", 1100));
  return withTax(vendor, lines);
}

const NORTHGATE_LIFTS = [
  { description: "19 ft scissor lift, daily rental", priceCents: 16500 },
  { description: "26 ft scissor lift, daily rental", priceCents: 21500 },
  { description: "Material lift 18 ft, daily rental", priceCents: 12000 },
];

/** Delivery is priced by distance zone. */
const NORTHGATE_DELIVERY_ZONES = [
  { description: "Delivery and pickup, zone 1", priceCents: 8500 },
  { description: "Delivery and pickup, zone 2", priceCents: 9500 },
  { description: "Delivery and pickup, zone 3", priceCents: 11000 },
  { description: "Delivery and pickup, zone 4", priceCents: 12500 },
];

export function northgateRentalCharges(vendor: VendorProfile, rng: SeededRandom): PrintedCharges {
  const lift = rng.pick(NORTHGATE_LIFTS);
  const days = rng.int(1, 2);
  const zone = rng.pick(NORTHGATE_DELIVERY_ZONES);
  const rental = makeInvoiceLine(lift.description, days, "day", lift.priceCents);
  const lines = [
    rental,
    makeInvoiceLine(zone.description, 1, "ea", zone.priceCents),
    makeInvoiceLine("Damage waiver (10% of rental)", 1, "ea", Math.round(rental.amountCents / 10)),
  ];
  if (rng.chance(0.3)) lines.push(makeInvoiceLine("Battery recharge on return", 1, "ea", 3500));
  return withTax(vendor, lines);
}

const OAKHURST_VEHICLES = ["Van 1", "Van 2", "Van 3", "Truck 4", "Truck 5", "Truck 6"];

export function oakhurstRepairCharges(vendor: VendorProfile, rng: SeededRandom, size: "routine" | "major"): PrintedCharges {
  const vehicle = rng.pick(OAKHURST_VEHICLES);
  const lines: InvoiceLine[] = [];
  if (size === "routine") {
    lines.push(makeInvoiceLine("Oil change and inspection, light truck", 1, "ea", 8995));
    const extras = rng.shuffled([
      { description: "Tire rotation and balance", cents: 6400 },
      { description: "Wiper blades, pair", cents: 2800 },
      { description: "Brake pads, front, set", cents: 8640 },
      { description: "Diagnostic scan", cents: 9500 },
      { description: "Cabin air filter", cents: 3450 },
    ]).slice(0, rng.int(0, 3));
    for (const extra of extras) lines.push(makeInvoiceLine(extra.description, 1, "ea", extra.cents));
    const laborHours = rng.int(0, 3) / 2;
    if (laborHours > 0) lines.push(makeInvoiceLine("Labor", laborHours, "hr", 11800));
  } else {
    lines.push(makeInvoiceLine(rng.pick(["Transmission service", "Front brake overhaul", "Water pump and belt replacement"]), 1, "ea", rng.int(30, 120) * 1000));
    lines.push(makeInvoiceLine("Labor", rng.int(8, 24) / 2, "hr", 11800));
  }
  return withTax(vendor, lines, [{ label: "Vehicle", value: vehicle }]);
}

/** One to `maxLines` different catalog items, each `minQty..maxQty`. */
export function catalogCharges(
  vendor: VendorProfile,
  rng: SeededRandom,
  opts: { minLines: number; maxLines: number; minQty: number; maxQty: number; skus?: string[] },
): PrintedCharges {
  const pool: CatalogItem[] = opts.skus ? opts.skus.map((sku) => catalogItem(vendor, sku)) : vendor.catalog;
  const picks = rng.shuffled(pool).slice(0, rng.int(opts.minLines, Math.min(opts.maxLines, pool.length)));
  const lines = picks.map((pick) => makeInvoiceLine(pick.description, rng.int(opts.minQty, opts.maxQty), pick.unit, pick.priceCents));
  return withTax(vendor, lines);
}

/** Counter purchases from suppliers we otherwise buy from on POs (no PO number, amount only in history). */
export function counterTicketCharges(vendor: VendorProfile, rng: SeededRandom): PrintedCharges {
  const equipment = vendor.catalog.filter((c) => c.priceCents >= 100000);
  if (equipment.length > 0 && rng.chance(0.75)) {
    // A same-day equipment swap: one or two units plus an accessory.
    const unit = rng.pick(equipment);
    const accessories = vendor.catalog.filter((c) => c.priceCents < 30000);
    const lines = [makeInvoiceLine(unit.description, rng.chance(0.45) ? 2 : 1, unit.unit, unit.priceCents)];
    if (accessories.length > 0) {
      const accessory = rng.pick(accessories);
      lines.push(makeInvoiceLine(accessory.description, rng.int(1, 2), accessory.unit, accessory.priceCents));
    }
    return withTax(vendor, lines);
  }
  const smallItems = vendor.catalog.filter((c) => c.priceCents < 100000);
  return catalogCharges(vendor, rng, { minLines: 1, maxLines: 3, minQty: 1, maxQty: 4, skus: smallItems.map((c) => c.sku) });
}

/**
 * A non-PO bill for this supplier, resampled until its total sits inside the supplier's usual
 * range and avoids `avoidAmounts` (so a new bill never repeats an amount we already paid).
 */
export function chargesForNonPoBill(
  vendor: VendorProfile,
  rng: SeededRandom,
  opts: {
    invoiceDate: string;
    ridgelineProgram?: RidgelineProgram;
    avoidAmounts?: Set<number>;
    oakhurstSize?: "routine" | "major";
    /** Extra ceiling, e.g. new bills that must stay under the $500 recurring-bill limit. */
    maxTotalCents?: number;
  },
): PrintedCharges {
  const range = vendor.usualRangeCents;
  for (let attempt = 0; attempt < 400; attempt++) {
    const charges = sampleCharges(vendor, rng, opts);
    const total = totalOfCharges(charges);
    if (range && (total < range.min || total > range.max)) continue;
    if (opts.maxTotalCents !== undefined && total > opts.maxTotalCents) continue;
    if (opts.avoidAmounts?.has(total)) continue;
    return charges;
  }
  throw new Error(`Could not generate a bill for ${vendor.id} inside its usual range.`);
}

function sampleCharges(
  vendor: VendorProfile,
  rng: SeededRandom,
  opts: { invoiceDate: string; ridgelineProgram?: RidgelineProgram; oakhurstSize?: "routine" | "major" },
): PrintedCharges {
  switch (vendor.id) {
    case "v-ridgeline":
      return ridgelineStatementCharges(vendor, rng, opts.invoiceDate, opts.ridgelineProgram ?? "vans");
    case "v-summit":
      return summitServiceCharges(vendor, rng);
    case "v-kestrel":
      return kestrelMonthlyCharges(vendor, rng, opts.invoiceDate);
    case "v-tinwhistle":
      return tinwhistleMonthlyCharges(vendor, rng, opts.invoiceDate);
    case "v-bluestem":
      return bluestemPickupCharges(vendor, rng);
    case "v-northgate":
      return northgateRentalCharges(vendor, rng);
    case "v-oakhurst":
      return oakhurstRepairCharges(vendor, rng, opts.oakhurstSize ?? "routine");
    case "v-silverbirch":
      return catalogCharges(vendor, rng, { minLines: 1, maxLines: 4, minQty: 1, maxQty: 3 });
    case "v-fernhill":
      return catalogCharges(vendor, rng, { minLines: 1, maxLines: 5, minQty: 1, maxQty: 4 });
    case "v-hollowbrook":
      return catalogCharges(vendor, rng, { minLines: 1, maxLines: 4, minQty: 1, maxQty: 3 });
    case "v-gristmill":
      return catalogCharges(vendor, rng, { minLines: 1, maxLines: 2, minQty: 1, maxQty: 3 });
    default:
      return counterTicketCharges(vendor, rng);
  }
}
