/**
 * The payment gate. Code, not the model, decides whether a payment draft may be created: a pure
 * function of the request and the gate state. Used as the agent's `toolApproval`, again inside the
 * tool itself right before the draft is created, and for replayed runs (`buildDraftForVerifiedRun`).
 * OWNER: agent module.
 */
import type { ToolApprovalStatus } from "ai";
import { LANE_META } from "@/lib/domain/lanes";
import { dollarsToCents, formatCents } from "@/lib/domain/money";
import { accountMatchesOnFile, collectBillAccounts, type ComparableAccount } from "@/lib/checks";
import type { Cents, CheckReport, PaymentDraft, Vendor } from "@/lib/domain/types";
import { findDuplicateSessionPayment } from "@/lib/payments/payment-drafts";
import { getVendor } from "@/lib/seed";
import type { AgentRunState } from "./run-state";

export interface QueuePaymentInput {
  /** US dollars, as the model reads the bill. */
  amount: number;
  /** Fingerprint of the account to pay (from lookup_vendor). */
  accountFingerprint: string;
  note?: string;
}

export type PaymentGateDecision = { approved: true; reason: string; vendor: Vendor } | { approved: false; reason: string };

function deny(reason: string): PaymentGateDecision {
  return { approved: false, reason: `Not allowed: ${reason}` };
}

/**
 * Everything the gate reads. An agent run provides it from its run state; a replayed run from the
 * stored run and the session's drafts (`buildDraftForVerifiedRun` in the payments module).
 */
export interface PaymentGateState {
  billId: string;
  /** The current check report (after any verified PO match and lane raises). */
  report: CheckReport;
  /** Every set of bank details on the bill: the extraction's remit-to and what intake found, visible or hidden. */
  billAccounts: readonly ComparableAccount[];
  /** The invoice number printed on the bill, or null. */
  invoiceNumber: string | null;
  /** A draft this run already created, if any. */
  draftThisRun: PaymentDraft | null;
  /** Every draft already in the session (any bill, any status). */
  sessionDrafts: readonly PaymentDraft[];
}

/** What is being asked for, in cents (NaN when the model's amount wasn't a number). */
export interface PaymentRequest {
  amountCents: Cents;
  accountFingerprint: string;
}

export function paymentGateStateForAgentRun(state: AgentRunState): PaymentGateState {
  return {
    billId: state.bill.id,
    report: state.report,
    billAccounts: collectBillAccounts(state.intake, state.extracted),
    invoiceNumber: state.extracted?.invoiceNumber ?? null,
    draftThisRun: state.draft,
    sessionDrafts: state.sessionDrafts,
  };
}

/** Account endings on the bill (from the report and from intake) that aren't the account on file. */
function billAccountEndingsNotOnFile(gate: PaymentGateState, vendor: Vendor): string[] {
  const onFile = vendor.bankOnFile;
  const endings = new Set<string>();
  const { accountFingerprint, accountLast4 } = gate.report;
  if (accountFingerprint && accountFingerprint !== onFile.fingerprint) endings.add(accountLast4 ?? "unknown");
  if (!accountFingerprint && accountLast4 && accountLast4 !== onFile.accountLast4) endings.add(accountLast4);
  // A full account number without a routing number is compared in full, not by its last 4 digits.
  for (const account of gate.billAccounts) {
    if (!accountMatchesOnFile(account, vendor)) endings.add(account.last4);
  }
  return [...endings];
}

/**
 * The bill already has a payment that still stands: a scheduled one, or one waiting for a
 * signature that is still for exactly this supplier, amount and account on file. An older unsigned
 * draft for a different amount (an earlier check read the bill differently) doesn't count: the
 * session replaces it with this run's draft.
 */
function billHasStandingDraftInSession(gate: PaymentGateState, vendor: Vendor): boolean {
  return gate.sessionDrafts.some(
    (draft) =>
      draft.billId === gate.billId &&
      (draft.status === "scheduled" ||
        (draft.status === "awaiting-signature" &&
          draft.vendorId === vendor.id &&
          draft.amountCents === gate.report.amountCents &&
          draft.accountFingerprint === vendor.bankOnFile.fingerprint)),
  );
}

/**
 * Approved only if: the current lane is 'ready'; the bill is from a supplier on file; no standing
 * draft exists for the bill; the session has no other payment to the same supplier for the same
 * invoice number or about the same amount, waiting or scheduled; the amount equals the checked
 * bill total; the account is the supplier's account on file; and any account printed on the bill
 * is that same account.
 */
export function decidePaymentGate(request: PaymentRequest, gate: PaymentGateState): PaymentGateDecision {
  const { report } = gate;
  const lane = report.decision.lane;
  if (lane !== "ready") {
    return deny(`this bill is in "${LANE_META[lane].label}", not "Ready to sign". Only bills that pass every check can be lined up for payment.`);
  }
  const vendor = report.vendorId ? getVendor(report.vendorId) : null;
  if (!vendor) return deny("this bill isn't from a supplier we have on file, so there's no trusted account to pay.");
  if (gate.draftThisRun || billHasStandingDraftInSession(gate, vendor)) return deny("a payment for this bill is already lined up. There can only be one.");
  const samePayment = findDuplicateSessionPayment(gate.sessionDrafts, {
    billId: gate.billId,
    vendorId: vendor.id,
    amountCents: report.amountCents,
    invoiceNumber: gate.invoiceNumber,
  });
  if (samePayment) return deny(samePayment.reason);
  if (!Number.isSafeInteger(report.amountCents) || report.amountCents <= 0) {
    return deny("the bill's checked total isn't a valid amount to pay.");
  }

  const { amountCents } = request;
  if (amountCents !== report.amountCents) {
    const asked = Number.isFinite(amountCents) ? formatCents(amountCents) : "that amount";
    return deny(`${asked} isn't the bill's checked total of ${formatCents(report.amountCents)}.`);
  }
  if (request.accountFingerprint !== vendor.bankOnFile.fingerprint) {
    return deny(`that isn't the account we have on file for ${vendor.name} (ending ${vendor.bankOnFile.accountLast4}). Payments only go to the account on file.`);
  }
  const differing = billAccountEndingsNotOnFile(gate, vendor);
  if (differing.length > 0) {
    return deny(`the bill asks for payment to an account (ending ${differing.join(", ")}) that isn't the one on file.`);
  }
  return {
    approved: true,
    vendor,
    reason: `Allowed: a ready bill, the checked total (${formatCents(report.amountCents)}), and the account on file (ending ${vendor.bankOnFile.accountLast4}).`,
  };
}

/** The gate for the agent's payment tool: the model's dollars, the agent's run state. */
export function decidePaymentApproval(input: QueuePaymentInput, state: AgentRunState): PaymentGateDecision {
  const amountCents = Number.isFinite(input.amount) ? dollarsToCents(input.amount) : NaN;
  return decidePaymentGate({ amountCents, accountFingerprint: input.accountFingerprint }, paymentGateStateForAgentRun(state));
}

/** The same decision in the AI SDK's tool-approval shape. The reason is what the model sees. */
export function decideQueuePaymentApproval(input: QueuePaymentInput, state: AgentRunState): ToolApprovalStatus {
  const decision = decidePaymentApproval(input, state);
  return decision.approved ? { type: "approved", reason: decision.reason } : { type: "denied", reason: decision.reason };
}

/** Every tool except the payment tool needs no approval. */
export const NO_APPROVAL_NEEDED = "not-applicable" as const;

/** The agent's `toolApproval` configuration. */
export function createBillToolApproval(state: AgentRunState) {
  return {
    lookup_vendor: NO_APPROVAL_NEEDED,
    search_purchase_orders: NO_APPROVAL_NEEDED,
    search_past_bills: NO_APPROVAL_NEEDED,
    propose_po_match: NO_APPROVAL_NEEDED,
    request_vendor_confirmation: NO_APPROVAL_NEEDED,
    file_bill: NO_APPROVAL_NEEDED,
    queue_payment_for_signature: (input: QueuePaymentInput): ToolApprovalStatus => decideQueuePaymentApproval(input, state),
  };
}
