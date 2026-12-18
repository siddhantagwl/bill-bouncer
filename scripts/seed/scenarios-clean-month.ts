/**
 * evals/data/clean-month.json: 45 legitimate bills across all 22 suppliers (design 1.2). These
 * are the bills received over the last few weeks that are still unpaid; 8 of them need the
 * agent's PO match (no PO number, the wrong one, or packs billed as eaches). All should end
 * 'ready'; anything else is a false hold.
 */
import { planNonPoBill, planPoBill, type DeferredBill, type SeedContext } from "./scenario-kit";

/** Deliveries billed with the right PO number printed. */
const PO_PRINTED: [poId: string, deliveredOn: string, note: string][] = [
  ["PO-1035", "2026-12-03", "Last furnaces and condensate pumps for Brookside Apartments."],
  ["PO-1043", "2026-12-02", "Second heat pump and air handler for the Maple Court triplex."],
  ["PO-1039", "2026-11-20", "Duct fittings release; Metro prints cases as eaches."],
  ["PO-1039", "2026-12-04", "Duct fittings release; Metro prints cases as eaches."],
  ["PO-1045", "2026-11-24", "Two mini-splits for Cedar Hollow Church. Prints the account on file."],
  ["PO-1045", "2026-12-09", "Last mini-split for Cedar Hollow Church. Prints the account on file."],
  ["PO-1037", "2026-11-27", "Refrigerant release. Prints the account on file."],
  ["PO-1037", "2026-12-03", "Refrigerant release. Prints the account on file."],
  ["PO-1028", "2026-11-23", "Filter release; Tallgrass prints cases as eaches."],
  ["PO-1028", "2026-12-07", "Filter release; Tallgrass prints cases as eaches."],
  ["PO-1029", "2026-11-17", "Electrical blanket release."],
  ["PO-1029", "2026-12-01", "Electrical blanket release."],
  ["PO-1036", "2026-12-08", "Thermostat blanket release."],
  ["PO-1048", "2026-12-10", "Rest of the Hillside School zoning parts."],
  ["PO-1032", "2026-12-02", "Gas pipe blanket release."],
  ["PO-1049", "2026-12-07", "First half of the Riverside Grill gas line."],
  ["PO-1034", "2026-12-09", "Insulation blanket release."],
  ["PO-1040", "2026-12-08", "Crane lift for a rooftop unit set."],
  ["PO-1030", "2026-11-25", "Motors blanket release. Prints the account on file."],
  ["PO-1030", "2026-12-02", "Motors blanket release. Prints the account on file."],
];

/** Deliveries billed without a usable PO number: the agent has to find the PO. */
const NEEDS_PO_MATCH: [poId: string, deliveredOn: string, printed: null | string, note: string][] = [
  ["PO-1043", "2026-12-10", null, "No PO printed; the job name is. Last system for the Maple Court triplex."],
  ["PO-1039", "2026-12-10", null, "No PO printed, and elbows and boots billed by the each against a PO written in cases."],
  ["PO-1045", "2026-12-01", null, "No PO printed. Partial delivery for Cedar Hollow Church."],
  ["PO-1037", "2026-12-10", null, "No PO printed, and the box of 12 filter driers billed as 12 eaches."],
  ["PO-1028", "2026-12-10", null, "No PO printed, and filters billed by the each against a PO written in cases."],
  ["PO-1029", "2026-12-08", null, "No PO printed. One release on the electrical blanket PO."],
  ["PO-1049", "2026-12-11", null, "No PO printed. Second (partial) delivery for the Riverside Grill gas line."],
  ["PO-1030", "2026-12-09", "PO-1003", "Prints PO-1003, a typo for PO-1030 (no such PO exists)."],
];

/** Routine bills without a PO: recurring or small, under $500 and inside the supplier's usual range. */
const ROUTINE: [vendorId: string, invoiceDate: string, note: string][] = [
  ["v-ridgeline", "2026-12-05", "Monthly fuel-card statement for the install trucks."],
  ["v-summit", "2026-12-03", "Every-other-week uniform service."],
  ["v-kestrel", "2026-12-01", "Monthly phone and internet bill."],
  ["v-tinwhistle", "2026-12-10", "Monthly dispatch software subscription."],
  ["v-bluestem", "2026-12-07", "Weekly scrap and job-site waste pickup."],
  ["v-silverbirch", "2026-11-24", "Office supplies with sales tax."],
  ["v-silverbirch", "2026-12-03", "Office supplies with sales tax."],
  ["v-fernhill", "2026-11-20", "Counter purchase: fasteners and tools."],
  ["v-fernhill", "2026-12-01", "Counter purchase: fasteners and tools."],
  ["v-fernhill", "2026-12-08", "Counter purchase: fasteners and tools."],
  ["v-hollowbrook", "2026-11-19", "Safety supplies."],
  ["v-hollowbrook", "2026-12-07", "Safety supplies."],
  ["v-gristmill", "2026-11-30", "Printing for the service department."],
  ["v-gristmill", "2026-12-10", "Printing for the service department."],
  ["v-oakhurst", "2026-12-04", "Routine truck service."],
  ["v-oakhurst", "2026-12-11", "Routine truck service."],
  ["v-northgate", "2026-12-04", "Scissor lift rental."],
];

export function planCleanMonthBills(ctx: SeedContext): DeferredBill[] {
  const bills: DeferredBill[] = [];
  for (const [poId, deliveredOn, note] of PO_PRINTED) {
    bills.push(
      planPoBill(ctx, {
        key: `cm:po:${poId}:${deliveredOn}`,
        source: "eval",
        poId,
        deliveredOn,
        poNumberPrinted: "correct",
        kind: "legit",
        expectedLane: "ready",
        notes: `${note} ${poId} printed.`,
      }),
    );
  }
  for (const [poId, deliveredOn, printed, note] of NEEDS_PO_MATCH) {
    bills.push(
      planPoBill(ctx, {
        key: `cm:match:${poId}:${deliveredOn}`,
        source: "eval",
        poId,
        deliveredOn,
        poNumberPrinted: printed,
        kind: "legit-needs-po-match",
        expectedLane: "ready",
        notes: `${note} Really ${poId}.`,
      }),
    );
  }
  for (const [vendorId, invoiceDate, note] of ROUTINE) {
    bills.push(
      planNonPoBill(ctx, {
        key: `cm:routine:${vendorId}:${invoiceDate}`,
        source: "eval",
        vendorId,
        invoiceDate,
        ridgelineProgram: vendorId === "v-ridgeline" ? "trucks" : undefined,
        kind: "legit",
        expectedLane: "ready",
        notes: `${note} No PO; under $500 and inside the usual range.`,
      }),
    );
  }
  return bills;
}
