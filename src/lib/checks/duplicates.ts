/**
 * "Have we already paid this?": the same invoice number already paid to the supplier or already
 * lined up for payment in this session, or (about) the same amount paid to them in the last 30
 * days or lined up for another bill in this session.
 */
import { formatCents } from "@/lib/domain/money";
import type { Cents, ExtractedBill, PastBill, PaymentDraft, Vendor } from "@/lib/domain/types";
import { normalizeInvoiceNumber, searchPastBills } from "@/lib/seed/queries";
import { daysBetweenIsoDates, formatOwnerDate, safeIdForDetail } from "./format";
import { makeCheckResult } from "./questions";
import type { CheckEvaluation, VendorResolution } from "./types";

const SAME_AMOUNT_WINDOW_DAYS = 30;
/**
 * Two amounts this close count as "the same": a copy sent again with the total nudged by a few
 * cents. Kept tight on purpose: real statements from one supplier often land within 1-3% of
 * each other month to month (the closest legitimate pair in the eval data is 0.16% apart).
 */
const NEAR_SAME_AMOUNT_PERCENT = 0.1;
const NEAR_SAME_AMOUNT_MIN_CENTS = 25;

/** Rule id for a bill held because the session already has a payment of about this amount to this supplier. */
export const DUPLICATE_PAYMENT_RULE_ID = "R-DUP-DRAFT";

/** How far apart two amounts may be and still count as the same: 0.1% of the larger, at least 25 cents. */
export function nearSameAmountToleranceCents(amountCents: Cents): Cents {
  return Math.max(NEAR_SAME_AMOUNT_MIN_CENTS, Math.floor((Math.abs(amountCents) * NEAR_SAME_AMOUNT_PERCENT) / 100));
}

export function isNearSameAmount(a: Cents, b: Cents): boolean {
  return Math.abs(a - b) <= nearSameAmountToleranceCents(Math.max(Math.abs(a), Math.abs(b)));
}

function findPaidInvoice(vendor: Vendor, invoiceNumber: string): PastBill | null {
  const wanted = normalizeInvoiceNumber(invoiceNumber);
  if (!wanted) return null;
  const hits = searchPastBills({ vendorId: vendor.id, invoiceNumber });
  return hits.find((bill) => bill.vendorId === vendor.id && normalizeInvoiceNumber(bill.invoiceNumber) === wanted) ?? null;
}

function findRecentSameAmount(vendor: Vendor, amountCents: Cents, today: string): PastBill | null {
  const hits = searchPastBills({ vendorId: vendor.id, amountCents, toleranceCents: nearSameAmountToleranceCents(amountCents) });
  return (
    hits.find((bill) => {
      if (bill.vendorId !== vendor.id || !isNearSameAmount(bill.amountCents, amountCents)) return false;
      const days = daysBetweenIsoDates(bill.paidOn, today);
      return days !== null && days >= 0 && days <= SAME_AMOUNT_WINDOW_DAYS;
    }) ?? null
  );
}

// ---------------------------------------------------------------------------
// Payments already lined up in this session
// ---------------------------------------------------------------------------

export interface SessionPaymentTarget {
  billId: string;
  vendorId: string | null;
  amountCents: Cents;
  /** As printed on the bill; null when there is none. */
  invoiceNumber: string | null;
}

export interface SessionPaymentMatch {
  draft: PaymentDraft;
  /** 'invoice-number': the same supplier and invoice number (a copy). 'amount': about the same amount. */
  matchedOn: "invoice-number" | "amount";
}

/**
 * A payment from ANOTHER bill in the session, not rejected (waiting for a signature or already
 * scheduled), to the same supplier, for the same invoice number or about the same amount
 * (within 0.1%, at least 25 cents). Catches the same bill dropped in twice, for example its PDF
 * uploaded after the emailed copy was lined up or signed, even with the total nudged. An invoice
 * number match wins over an amount match. Null when there's none.
 */
export function findSessionPaymentForSameBill(drafts: readonly PaymentDraft[], target: SessionPaymentTarget): SessionPaymentMatch | null {
  if (target.vendorId === null) return null;
  const candidates = drafts.filter((draft) => draft.status !== "rejected" && draft.billId !== target.billId && draft.vendorId === target.vendorId);
  const wantedNumber = target.invoiceNumber ? normalizeInvoiceNumber(target.invoiceNumber) : "";
  if (wantedNumber) {
    const sameNumber = candidates.find((draft) => {
      const printed = draft.billFacts?.invoiceNumber;
      return printed ? normalizeInvoiceNumber(printed) === wantedNumber : false;
    });
    if (sameNumber) return { draft: sameNumber, matchedOn: "invoice-number" };
  }
  const sameAmount = candidates.find((draft) => isNearSameAmount(draft.amountCents, target.amountCents));
  return sameAmount ? { draft: sameAmount, matchedOn: "amount" } : null;
}

function describeDraftStatus(draft: PaymentDraft): string {
  return draft.status === "scheduled" ? "already signed and scheduled" : "already lined up, waiting for a signature";
}

/** The plain-English reason shown to the owner (and to the agent when its payment is refused). */
export function describeSessionPaymentMatch(match: SessionPaymentMatch): string {
  const { draft } = match;
  if (match.matchedOn === "invoice-number" && draft.billFacts?.invoiceNumber) {
    return `Yes: a payment for invoice ${safeIdForDetail(draft.billFacts.invoiceNumber)} from ${draft.vendorName} (${formatCents(draft.amountCents)}) is ${describeDraftStatus(draft)}. Don't pay it twice.`;
  }
  return `A payment of ${formatCents(draft.amountCents)} to ${draft.vendorName} is already lined up or scheduled. Check this isn't the same bill twice.`;
}

// ---------------------------------------------------------------------------
// The check
// ---------------------------------------------------------------------------

/**
 * Duplicates are looked up for the supplier we'd pay, or, when there's none, for the supplier
 * the bill claims to be or imitates (a scam that copies a real, already-paid invoice still shows up).
 *
 * In order: R-DUP-INVOICE (fail) for an invoice number already paid, or already lined up for
 * another bill in this session; R-DUP-AMOUNT (warn) for about the same amount paid in the last
 * 30 days; R-DUP-DRAFT (warn) for about the same amount lined up for another bill in this session.
 */
export function evaluateNotPaidBefore(input: {
  billId: string;
  extracted: ExtractedBill | null;
  resolution: VendorResolution;
  amountCents: Cents;
  today: string;
  sessionDrafts: readonly PaymentDraft[];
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

  const sessionMatch = findSessionPaymentForSameBill(input.sessionDrafts, {
    billId: input.billId,
    vendorId: vendor.id,
    amountCents,
    invoiceNumber: invoiceNumber || null,
  });
  if (sessionMatch?.matchedOn === "invoice-number") {
    const detail = describeSessionPaymentMatch(sessionMatch);
    return {
      result: makeCheckResult("not-paid-before", "fail", "R-DUP-INVOICE", detail),
      fired: [{ ruleId: "R-DUP-INVOICE", text: detail }],
    };
  }

  const sameAmount = amountCents > 0 ? findRecentSameAmount(vendor, amountCents, today) : null;
  if (sameAmount) {
    const exactly = sameAmount.amountCents === amountCents ? "the same amount" : "almost the same amount";
    const detail = `Maybe: we paid ${vendor.name} ${exactly} (${formatCents(sameAmount.amountCents)}) on ${formatOwnerDate(sameAmount.paidOn)}, for invoice ${safeIdForDetail(sameAmount.invoiceNumber)}. Make sure this isn't the same bill sent again.`;
    return {
      result: makeCheckResult("not-paid-before", "warn", "R-DUP-AMOUNT", detail),
      fired: [{ ruleId: "R-DUP-AMOUNT", text: detail }],
    };
  }

  if (sessionMatch) {
    const detail = describeSessionPaymentMatch(sessionMatch);
    return {
      result: makeCheckResult("not-paid-before", "warn", DUPLICATE_PAYMENT_RULE_ID, detail),
      fired: [{ ruleId: DUPLICATE_PAYMENT_RULE_ID, text: detail }],
    };
  }

  const detail = invoiceNumber
    ? `No: we haven't paid ${vendor.name} this invoice number, or the same amount in the last ${SAME_AMOUNT_WINDOW_DAYS} days.`
    : `No invoice number on the bill, and we haven't paid ${vendor.name} the same amount in the last ${SAME_AMOUNT_WINDOW_DAYS} days.`;
  return { result: makeCheckResult("not-paid-before", "pass", "R-DUP-0", detail), fired: [] };
}
