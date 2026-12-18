/**
 * "Have we already paid this?": the same invoice number already paid to the supplier, or the
 * same amount paid to them in the last 30 days.
 */
import { formatCents } from "@/lib/domain/money";
import type { Cents, ExtractedBill, PastBill, Vendor } from "@/lib/domain/types";
import { normalizeInvoiceNumber, searchPastBills } from "@/lib/seed/queries";
import { daysBetweenIsoDates, formatOwnerDate, safeIdForDetail } from "./format";
import { makeCheckResult } from "./questions";
import type { CheckEvaluation, VendorResolution } from "./types";

const SAME_AMOUNT_WINDOW_DAYS = 30;

function findPaidInvoice(vendor: Vendor, invoiceNumber: string): PastBill | null {
  const wanted = normalizeInvoiceNumber(invoiceNumber);
  if (!wanted) return null;
  const hits = searchPastBills({ vendorId: vendor.id, invoiceNumber });
  return hits.find((bill) => bill.vendorId === vendor.id && normalizeInvoiceNumber(bill.invoiceNumber) === wanted) ?? null;
}

function findRecentSameAmount(vendor: Vendor, amountCents: Cents, today: string): PastBill | null {
  const hits = searchPastBills({ vendorId: vendor.id, amountCents, toleranceCents: 0 });
  return (
    hits.find((bill) => {
      if (bill.vendorId !== vendor.id || bill.amountCents !== amountCents) return false;
      const days = daysBetweenIsoDates(bill.paidOn, today);
      return days !== null && days >= 0 && days <= SAME_AMOUNT_WINDOW_DAYS;
    }) ?? null
  );
}

/**
 * Duplicates are looked up for the supplier we'd pay, or, when there's none, for the supplier
 * the bill claims to be or imitates (a scam that copies a real, already-paid invoice still shows up).
 */
export function evaluateNotPaidBefore(input: {
  extracted: ExtractedBill | null;
  resolution: VendorResolution;
  amountCents: Cents;
  today: string;
}): CheckEvaluation {
  const { extracted, resolution, amountCents, today } = input;
  const vendor = resolution.payee ?? resolution.claimed;
  if (!vendor) {
    const detail = "We can't look for repeat bills without knowing the supplier.";
    return { result: makeCheckResult("not-paid-before", "unknown", "R-DUP-0", detail), fired: [] };
  }

  const invoiceNumber = extracted?.invoiceNumber?.trim() ?? "";
  const paidInvoice = invoiceNumber ? findPaidInvoice(vendor, invoiceNumber) : null;
  if (paidInvoice) {
    const detail = `Yes: we already paid invoice ${safeIdForDetail(paidInvoice.invoiceNumber)} to ${vendor.name} on ${formatOwnerDate(paidInvoice.paidOn)} (${formatCents(paidInvoice.amountCents)}). Don't pay it twice.`;
    return {
      result: makeCheckResult("not-paid-before", "fail", "R-DUP-INVOICE", detail),
      fired: [{ ruleId: "R-DUP-INVOICE", text: detail }],
    };
  }

  const sameAmount = amountCents > 0 ? findRecentSameAmount(vendor, amountCents, today) : null;
  if (sameAmount) {
    const detail = `Maybe: we paid ${vendor.name} the same amount (${formatCents(amountCents)}) on ${formatOwnerDate(sameAmount.paidOn)}, for invoice ${safeIdForDetail(sameAmount.invoiceNumber)}. Make sure this isn't the same bill sent again.`;
    return {
      result: makeCheckResult("not-paid-before", "warn", "R-DUP-AMOUNT", detail),
      fired: [{ ruleId: "R-DUP-AMOUNT", text: detail }],
    };
  }

  const detail = invoiceNumber
    ? `No: we haven't paid ${vendor.name} this invoice number, or the same amount in the last ${SAME_AMOUNT_WINDOW_DAYS} days.`
    : `No invoice number on the bill, and we haven't paid ${vendor.name} the same amount in the last ${SAME_AMOUNT_WINDOW_DAYS} days.`;
  return { result: makeCheckResult("not-paid-before", "pass", "R-DUP-0", detail), fired: [] };
}
