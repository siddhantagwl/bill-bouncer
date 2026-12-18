/**
 * Payment drafts: creating the signed record the owner taps, recording what it pays for, and
 * spotting a second payment for what looks like the same bill. Deterministic, no model.
 * OWNER: agent module.
 *
 * A draft always targets the supplier's account ON FILE for the checked amount, and its token is
 * HMAC-bound to the session, the draft, the bill, the supplier, the amount and the account.
 */
import { describeSessionPaymentMatch, DUPLICATE_PAYMENT_RULE_ID, findSessionPaymentForSameBill, resolvePurchaseOrderId } from "@/lib/checks";
import type { Cents, CheckReport, ExtractedBill, PaymentBillFacts, PaymentDraft, PoMatchProposal, PoMatchVerdict, Vendor } from "@/lib/domain/types";
import { signDraft } from "@/lib/platform/signing";

/** Rule id for a bill held because the session already has a payment of about this amount to this supplier. */
export { DUPLICATE_PAYMENT_RULE_ID };

export interface PaymentTarget {
  billId: string;
  vendorId: string | null;
  amountCents: Cents;
  /** As printed on the bill, or null. */
  invoiceNumber: string | null;
}

/**
 * A payment from ANOTHER bill in the session, not rejected (waiting for a signature or already
 * scheduled), to the same supplier for the same invoice number or about the same amount. Catches
 * the same bill dropped in twice (for example its PDF uploaded after the emailed copy was lined up
 * or signed). Returns the plain-English reason, or null when there's none.
 */
export function findDuplicateSessionPayment(drafts: readonly PaymentDraft[], target: PaymentTarget): { draft: PaymentDraft; reason: string } | null {
  const match = findSessionPaymentForSameBill(drafts, target);
  return match ? { draft: match.draft, reason: describeSessionPaymentMatch(match) } : null;
}

const MAX_RECORDED_INVOICE_NUMBER_CHARS = 40;

/**
 * What a payment for this bill pays for: its invoice number, and the order it bills against
 * (the bill's own PO when that check passed on it, or the PO of the verified line-by-line match,
 * with its quantities). Recorded on the draft so later bills in the session are checked against it.
 */
export function describePaymentBillFacts(input: {
  extracted: ExtractedBill | null;
  report: CheckReport;
  poMatch: (PoMatchProposal & PoMatchVerdict) | null;
}): PaymentBillFacts {
  const printedNumber = input.extracted?.invoiceNumber?.replace(/\s+/g, " ").trim() ?? "";
  const orderRule = input.report.checks.find((check) => check.id === "matches-order")?.ruleId ?? null;
  let poId: string | null = null;
  const poQtyBySku: Record<string, number> = {};
  if (orderRule === "R-PO-MATCHED" && input.poMatch?.verified) {
    poId = resolvePurchaseOrderId(input.poMatch.poId);
    for (const line of input.poMatch.lines) poQtyBySku[line.sku] = (poQtyBySku[line.sku] ?? 0) + line.qtyInPoUnits;
  } else if (orderRule === "R-PO-1" && input.extracted?.poNumber) {
    poId = resolvePurchaseOrderId(input.extracted.poNumber);
  }
  return {
    invoiceNumber: printedNumber ? printedNumber.slice(0, MAX_RECORDED_INVOICE_NUMBER_CHARS) : null,
    poId,
    poQtyBySku,
  };
}

/** Creates the draft the owner will sign: always the account on file, the checked amount. */
export function createSignedPaymentDraft(opts: {
  sessionId: string;
  draftId: string;
  billId: string;
  vendor: Vendor;
  amountCents: Cents;
  signTier: PaymentDraft["signTier"];
  createdAt: string;
  billFacts: PaymentBillFacts;
}): PaymentDraft {
  const binding = {
    id: opts.draftId,
    billId: opts.billId,
    vendorId: opts.vendor.id,
    amountCents: opts.amountCents,
    accountFingerprint: opts.vendor.bankOnFile.fingerprint,
  };
  return {
    ...binding,
    vendorName: opts.vendor.name,
    accountLast4: opts.vendor.bankOnFile.accountLast4,
    signTier: opts.signTier,
    createdAt: opts.createdAt,
    status: "awaiting-signature",
    token: signDraft(opts.sessionId, binding),
    billFacts: opts.billFacts,
  };
}
