/**
 * "Does it match what we ordered and received?": the bill against purchase orders, deliveries and
 * what's already been billed. Also re-verifies the agent's proposed line-by-line PO matches.
 */
import { dollarsToCents, formatCents } from "@/lib/domain/money";
import type {
  Cents,
  ExtractedBill,
  POLine,
  PoMatchProposal,
  PoMatchVerdict,
  PurchaseOrder,
  Vendor,
} from "@/lib/domain/types";
import { getPurchaseOrder, getVendor } from "@/lib/seed";
import { searchPurchaseOrders, type PoSearchHit } from "@/lib/seed/queries";
import { formatPercentOf, formatQuantityWithUnit, safeIdForDetail } from "./format";
import { makeCheckResult } from "./questions";
import type { CheckEvaluation, VendorResolution } from "./types";

/** A bill may come to 5% over what's been delivered and not yet billed (freight, rounding). */
const PO_OVER_TOLERANCE_PERCENT = 5;
/** A matched unit price may differ from the PO price by up to 5%. */
const PRICE_TOLERANCE_PERCENT = 5;
/** Matched amounts must come within 1% (or $1) of the bill. */
const MATCH_TOLERANCE_PERCENT = 1;
const MATCH_TOLERANCE_MIN_CENTS = 100;
/** Recurring bills without a PO pass only under this amount. */
const RECURRING_UNDER_CENTS: Cents = 50_000;

/** 'po 1042', 'PO#1042', '1042', 'P.O. 1042' -> 'PO-1042'. Anything else is returned uppercased. */
export function normalizePoNumber(raw: string): string {
  const compact = raw.trim().toUpperCase().replace(/\s+/g, "");
  const numbered = compact.match(/^(?:P\.?O\.?)?[#:-]?(\d+)$/);
  return numbered ? `PO-${numbered[1]}` : compact;
}

function findBillPurchaseOrder(poNumber: string): PurchaseOrder | null {
  return getPurchaseOrder(normalizePoNumber(poNumber)) ?? getPurchaseOrder(poNumber.trim());
}

function findPoSearchHit(po: PurchaseOrder): PoSearchHit | null {
  return searchPurchaseOrders({ poId: po.id }).find((hit) => hit.po.id === po.id) ?? null;
}

function vendorDisplayName(vendorId: string): string {
  return getVendor(vendorId)?.name ?? "another supplier";
}

function isWithinMatchTolerance(matchedCents: Cents, billedCents: Cents): boolean {
  const difference = Math.abs(matchedCents - billedCents);
  return difference <= MATCH_TOLERANCE_MIN_CENTS || difference * 100 <= MATCH_TOLERANCE_PERCENT * Math.abs(billedCents);
}

const EACH_UNITS = new Set(["ea", "each", "pc", "pcs", "piece", "pieces", "unit", "units", "ct", "count"]);
const UNIT_SYNONYMS: Record<string, string> = {
  cs: "case",
  cases: "case",
  gallon: "gal",
  gallons: "gal",
  gals: "gal",
  mo: "month",
  mos: "month",
  months: "month",
  monthly: "month",
  bx: "box",
  boxes: "box",
};

function canonicalUnitName(unit: string): string {
  const u = unit.trim().toLowerCase().replace(/\.$/, "");
  if (EACH_UNITS.has(u)) return "ea";
  return UNIT_SYNONYMS[u] ?? u;
}

/**
 * When the bill's unit and the PO's unit can be related (same unit, or "each" vs a pack with a
 * known size), the matched quantity must agree with the bill: 72 ea billed = 6 cases of 12.
 */
function describeQuantityConversionProblem(
  billLine: ExtractedBill["lines"][number],
  poLine: POLine,
  qtyInPoUnits: number,
): string | null {
  const billUnit = canonicalUnitName(billLine.unit);
  const poUnit = canonicalUnitName(poLine.unit);
  let expected: number | null = null;
  if (billUnit === poUnit) expected = billLine.quantity;
  else if (billUnit === "ea" && poLine.packSize && poLine.packSize > 0) expected = billLine.quantity / poLine.packSize;
  if (expected === null) return null;
  if (Math.abs(expected - qtyInPoUnits) <= 1e-6 * Math.max(1, Math.abs(expected))) return null;
  return `the bill has ${formatQuantityWithUnit(billLine.quantity, billLine.unit)}, which is ${formatQuantityWithUnit(expected, poLine.unit)}, not ${formatQuantityWithUnit(qtyInPoUnits, poLine.unit)}.`;
}

function unverifiedPoMatch(mismatch: string): PoMatchVerdict {
  return { verified: false, mismatches: [mismatch], matchedAmountCents: 0 };
}

/**
 * Re-verifies an agent's line-by-line PO match: the PO exists and is the bill's supplier's; every
 * bill line it uses exists and is used once; quantities (in PO units) fit what's been delivered
 * and not yet billed; unit prices are within 5% of the PO price; each matched line agrees with the
 * bill line; and the matched lines add up to the bill total within 1% (or $1).
 */
export function verifyPoMatch(
  proposal: PoMatchProposal,
  ctx: { extracted: ExtractedBill; vendorId: string | null },
): PoMatchVerdict {
  const { extracted, vendorId } = ctx;
  if (!vendorId) return unverifiedPoMatch("We don't know which of our suppliers sent this bill, so it can't be matched to an order.");
  const po = findBillPurchaseOrder(proposal.poId);
  if (!po) return unverifiedPoMatch(`There's no order ${safeIdForDetail(proposal.poId)} on file.`);
  if (po.vendorId !== vendorId) {
    return unverifiedPoMatch(`${po.id} is an order with ${vendorDisplayName(po.vendorId)}, not with ${vendorDisplayName(vendorId)}.`);
  }
  const hit = findPoSearchHit(po);
  if (!hit) return unverifiedPoMatch(`We couldn't find the deliveries for ${po.id}.`);

  const mismatches: string[] = [];
  if (proposal.deliveryId && !hit.deliveries.some((delivery) => delivery.id === proposal.deliveryId)) {
    mismatches.push(`Delivery ${safeIdForDetail(proposal.deliveryId)} isn't one of ${po.id}'s deliveries.`);
  }
  if (proposal.lines.length === 0) mismatches.push("The match doesn't cover any line of the bill.");

  const usedBillLines = new Set<number>();
  const matchedQtyBySku = new Map<string, { qty: number; poLine: POLine }>();
  let matchedAmountCents = 0;

  for (const line of proposal.lines) {
    const index = line.billLineIndex;
    const label = `Bill line ${Number.isInteger(index) ? index + 1 : safeIdForDetail(String(index))}`;
    if (!Number.isInteger(index) || index < 0 || index >= extracted.lines.length) {
      mismatches.push(`${label} doesn't exist (the bill has ${extracted.lines.length} line${extracted.lines.length === 1 ? "" : "s"}).`);
      continue;
    }
    if (usedBillLines.has(index)) {
      mismatches.push(`${label} is matched more than once.`);
      continue;
    }
    usedBillLines.add(index);

    const poLine = po.lines.find((candidate) => candidate.sku === line.sku);
    if (!poLine) {
      mismatches.push(`${label}: item ${safeIdForDetail(line.sku)} isn't on ${po.id}.`);
      continue;
    }
    if (!Number.isFinite(line.qtyInPoUnits) || line.qtyInPoUnits <= 0) {
      mismatches.push(`${label}: the matched quantity has to be more than zero.`);
      continue;
    }
    if (!Number.isFinite(line.unitPriceCentsInPoUnits) || line.unitPriceCentsInPoUnits < 0) {
      mismatches.push(`${label}: the matched price isn't a valid amount.`);
      continue;
    }

    const perUnit = formatQuantityWithUnit(1, poLine.unit).replace(/^1 /, "");
    if (Math.abs(line.unitPriceCentsInPoUnits - poLine.unitPriceCents) * 100 > PRICE_TOLERANCE_PERCENT * poLine.unitPriceCents) {
      mismatches.push(
        `${label}: ${formatCents(Math.round(line.unitPriceCentsInPoUnits))} per ${perUnit} is more than 5% away from the order price of ${formatCents(poLine.unitPriceCents)} per ${perUnit}.`,
      );
    }

    const billLine = extracted.lines[index];
    const conversionProblem = describeQuantityConversionProblem(billLine, poLine, line.qtyInPoUnits);
    if (conversionProblem) mismatches.push(`${label}: ${conversionProblem}`);

    const matchedLineCents = Math.round(line.qtyInPoUnits * line.unitPriceCentsInPoUnits);
    const billLineCents = dollarsToCents(billLine.amount);
    if (!isWithinMatchTolerance(matchedLineCents, billLineCents)) {
      mismatches.push(
        `${label}: ${formatQuantityWithUnit(line.qtyInPoUnits, poLine.unit)} at ${formatCents(Math.round(line.unitPriceCentsInPoUnits))} is ${formatCents(matchedLineCents)}, but the bill line says ${formatCents(billLineCents)}.`,
      );
    }

    matchedAmountCents += matchedLineCents;
    const sofar = matchedQtyBySku.get(poLine.sku);
    matchedQtyBySku.set(poLine.sku, { qty: (sofar?.qty ?? 0) + line.qtyInPoUnits, poLine });
  }

  for (const [sku, { qty, poLine }] of matchedQtyBySku) {
    const unbilled = hit.unbilledQtyBySku[sku] ?? 0;
    if (qty > unbilled + 1e-9) {
      mismatches.push(
        `${formatQuantityWithUnit(qty, poLine.unit)} of ${safeIdForDetail(sku)} matched, but only ${formatQuantityWithUnit(unbilled, poLine.unit)} ${unbilled === 1 ? "has" : "have"} been delivered and not yet billed on ${po.id}.`,
      );
    }
  }

  const billTotalCents = dollarsToCents(extracted.total);
  if (!isWithinMatchTolerance(matchedAmountCents, billTotalCents)) {
    mismatches.push(`The matched lines add up to ${formatCents(matchedAmountCents)}, but the bill's total is ${formatCents(billTotalCents)}.`);
  }

  return { verified: mismatches.length === 0, mismatches, matchedAmountCents };
}

// ---------------------------------------------------------------------------
// The matches-order check
// ---------------------------------------------------------------------------

function isRecurringBill(vendor: Vendor, amountCents: Cents, accountsMatchOnFile: boolean): boolean {
  return (
    amountCents > 0 &&
    amountCents < RECURRING_UNDER_CENTS &&
    amountCents >= vendor.typicalBill.minCents &&
    amountCents <= vendor.typicalBill.maxCents &&
    accountsMatchOnFile
  );
}

function poMissingEvaluation(detail: string): CheckEvaluation {
  return {
    result: makeCheckResult("matches-order", "warn", "R-PO-MISSING", detail),
    fired: [{ ruleId: "R-PO-MISSING", text: detail }],
  };
}

/**
 * The check before any agent match: R-PO-1, R-PO-OVER, R-PO-RECURRING or R-PO-MISSING. A PO
 * counts as usable when it exists, is the payee's, and still has delivered-but-unbilled goods; any
 * other PO number is "no usable PO" (the PO hold), so the agent can look for the right one.
 */
function evaluateOrderOnItsOwn(input: {
  extracted: ExtractedBill | null;
  payee: Vendor | null;
  amountCents: Cents;
  accountsMatchOnFile: boolean;
}): CheckEvaluation {
  const { extracted, payee, amountCents, accountsMatchOnFile } = input;
  if (!extracted) return poMissingEvaluation("We couldn't read the bill, so we can't match it to an order.");
  if (!payee) return poMissingEvaluation("We can't match this bill to an order because it isn't from a supplier we know.");

  const poNumber = extracted.poNumber?.trim() ?? "";
  if (!poNumber) {
    if (isRecurringBill(payee, amountCents, accountsMatchOnFile)) {
      const range = `${formatCents(payee.typicalBill.minCents)} to ${formatCents(payee.typicalBill.maxCents)}`;
      const detail = `No order needed: a regular bill from ${payee.name}, and ${formatCents(amountCents)} is inside their usual ${range}.`;
      return { result: makeCheckResult("matches-order", "pass", "R-PO-RECURRING", detail), fired: [] };
    }
    return poMissingEvaluation("There's no order number (PO) on this bill. The assistant will look for the order it belongs to.");
  }

  const po = findBillPurchaseOrder(poNumber);
  if (!po) return poMissingEvaluation(`The bill lists order ${safeIdForDetail(poNumber)}, but we have no order with that number.`);
  if (po.vendorId !== payee.id) {
    return poMissingEvaluation(`The bill lists ${po.id}, but that order is with ${vendorDisplayName(po.vendorId)}, not ${payee.name}.`);
  }
  const hit = findPoSearchHit(po);
  const unbilled = hit?.unbilledValueCents ?? 0;
  if (unbilled <= 0) {
    return poMissingEvaluation(`Everything delivered on ${po.id} has already been billed, so this bill doesn't fit that order.`);
  }

  if (amountCents * 100 <= unbilled * (100 + PO_OVER_TOLERANCE_PERCENT)) {
    const detail = `Matches ${po.id}: this bill (${formatCents(amountCents)}) is within what's been delivered and not yet billed (${formatCents(unbilled)}).`;
    return { result: makeCheckResult("matches-order", "pass", "R-PO-1", detail), fired: [] };
  }
  const over = amountCents - unbilled;
  const detail = `This bill (${formatCents(amountCents)}) is ${formatCents(over)} (${formatPercentOf(over, unbilled)}) more than what's been delivered and not yet billed on ${po.id} (${formatCents(unbilled)}).`;
  return {
    result: makeCheckResult("matches-order", "fail", "R-PO-OVER", detail),
    fired: [{ ruleId: "R-PO-OVER", text: detail }],
  };
}

/**
 * R-PO-1 / R-PO-RECURRING / R-PO-OVER / R-PO-MISSING, and R-PO-MATCHED when the agent's match
 * re-verifies. A match can only replace R-PO-MISSING (the PO hold); it never overrides R-PO-OVER
 * on the bill's own PO.
 */
export function evaluateMatchesOrder(input: {
  extracted: ExtractedBill | null;
  resolution: VendorResolution;
  amountCents: Cents;
  accountsMatchOnFile: boolean;
  poMatch: (PoMatchProposal & PoMatchVerdict) | null;
}): CheckEvaluation {
  const { extracted, resolution, amountCents, accountsMatchOnFile, poMatch } = input;
  const payee = resolution.payee;
  const onItsOwn = evaluateOrderOnItsOwn({ extracted, payee, amountCents, accountsMatchOnFile });
  if (onItsOwn.result.ruleId !== "R-PO-MISSING" || !poMatch?.verified || !extracted || !payee) return onItsOwn;

  // Trust nothing passed in: verify the proposal again against the records.
  const recheck = verifyPoMatch(poMatch, { extracted, vendorId: payee.id });
  if (!recheck.verified) {
    const detail = `${onItsOwn.result.detail} The assistant's proposed match didn't check out: ${recheck.mismatches.join(" ")}`;
    return { result: { ...onItsOwn.result, detail }, fired: [{ ruleId: "R-PO-MISSING", text: detail }] };
  }
  const po = findBillPurchaseOrder(poMatch.poId);
  const poId = po?.id ?? safeIdForDetail(poMatch.poId);
  const detail = `The assistant matched this bill to ${poId} line by line, and we double-checked it: ${formatCents(recheck.matchedAmountCents)} of goods delivered and not yet billed, at the order's prices.`;
  return { result: makeCheckResult("matches-order", "pass", "R-PO-MATCHED", detail), fired: [] };
}
