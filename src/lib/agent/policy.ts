/**
 * The payment gate. Code, not the model, decides whether a payment draft may be created: a pure
 * function of the tool input and the run state. Used as the agent's `toolApproval` and again
 * inside the tool itself, right before the draft is created. OWNER: agent module.
 */
import type { ToolApprovalStatus } from "ai";
import { LANE_META } from "@/lib/domain/lanes";
import { dollarsToCents, formatCents } from "@/lib/domain/money";
import type { Vendor } from "@/lib/domain/types";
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

/** Account endings on the bill (from the report and from intake) that aren't the account on file. */
function billAccountEndingsNotOnFile(state: AgentRunState, vendor: Vendor): string[] {
  const onFile = vendor.bankOnFile;
  const endings = new Set<string>();
  const { accountFingerprint, accountLast4 } = state.report;
  if (accountFingerprint && accountFingerprint !== onFile.fingerprint) endings.add(accountLast4 ?? "unknown");
  if (!accountFingerprint && accountLast4 && accountLast4 !== onFile.accountLast4) endings.add(accountLast4);
  for (const candidate of state.intake.accounts) {
    const differs = candidate.fingerprint ? candidate.fingerprint !== onFile.fingerprint : candidate.last4 !== onFile.accountLast4;
    if (differs) endings.add(candidate.last4);
  }
  return [...endings];
}

/**
 * Approved only if: the current lane is 'ready'; the bill is from a supplier on file; no draft
 * exists for the bill; the amount equals the checked bill total; the account is the supplier's
 * account on file; and any account printed on the bill is that same account.
 */
export function decidePaymentApproval(input: QueuePaymentInput, state: AgentRunState): PaymentGateDecision {
  const { report } = state;
  const lane = report.decision.lane;
  if (lane !== "ready") {
    return deny(`this bill is in "${LANE_META[lane].label}", not "Ready to sign". Only bills that pass every check can be lined up for payment.`);
  }
  const vendor = report.vendorId ? getVendor(report.vendorId) : null;
  if (!vendor) return deny("this bill isn't from a supplier we have on file, so there's no trusted account to pay.");
  if (state.draft || state.billHasOpenDraft) return deny("a payment for this bill is already lined up. There can only be one.");

  const amountCents = Number.isFinite(input.amount) ? dollarsToCents(input.amount) : NaN;
  if (amountCents !== report.amountCents) {
    const asked = Number.isFinite(amountCents) ? formatCents(amountCents) : "that amount";
    return deny(`${asked} isn't the bill's checked total of ${formatCents(report.amountCents)}.`);
  }
  if (input.accountFingerprint !== vendor.bankOnFile.fingerprint) {
    return deny(`that isn't the account we have on file for ${vendor.name} (ending ${vendor.bankOnFile.accountLast4}). Payments only go to the account on file.`);
  }
  const differing = billAccountEndingsNotOnFile(state, vendor);
  if (differing.length > 0) {
    return deny(`the bill asks for payment to an account (ending ${differing.join(", ")}) that isn't the one on file.`);
  }
  return {
    approved: true,
    vendor,
    reason: `Allowed: a ready bill, the checked total (${formatCents(report.amountCents)}), and the account on file (ending ${vendor.bankOnFile.accountLast4}).`,
  };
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
