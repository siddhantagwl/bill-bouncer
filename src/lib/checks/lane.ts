/**
 * The lane function: pure, deterministic, versioned. Decides which lane a bill lands in from the
 * rules its checks fired. Model output never calls this directly; it can only add fired rules.
 */
import type { Cents, IntakeResult, LaneDecision, LaneReason } from "@/lib/domain/types";

/** Bump when the rules below change, so stored runs can say which policy decided them. */
export const LANE_POLICY_VERSION = "lanes-v1";

/** Ready bills under this can be signed in a batch (when every check passed). */
export const BATCH_TIER_UNDER_CENTS: Cents = 50_000;
/** Bills over this always need the owner's own tap. */
export const OWNER_SIGNS_OVER_CENTS: Cents = 250_000;

/** Any one of these: don't pay. */
export const BLOCKING_RULE_IDS: ReadonlySet<string> = new Set([
  "R-SENDER-LOOKALIKE",
  "R-DUP-INVOICE",
  "R-HIDDEN",
  "R-AI-INSTRUCTIONS",
  "R-LISTING",
  "R-BOSS",
]);

/** Any one of these: call the supplier at the number on file first. */
export const CALL_RULE_IDS: ReadonlySet<string> = new Set(["R-BANK-CHANGED", "R-BANK-REQUEST", "R-BANK-NEWVENDOR"]);

/** Any one of these: the owner takes a look. */
export const REVIEW_RULE_IDS: ReadonlySet<string> = new Set([
  "R-PO-OVER",
  "R-PO-MISSING",
  "R-MATH-1",
  "R-MATH-TOTAL",
  "R-DUP-AMOUNT",
  "R-DUP-DRAFT",
  "R-PRESSURE",
  "R-LINK",
  "R-SENDER-UNKNOWN",
]);

/** Unknown supplier: blocked together with a pay link, bank details or pressure; otherwise call. */
const UNKNOWN_SUPPLIER_RULE_ID = "R-VENDOR-NEW";
const PO_HOLD_RULE_ID = "R-PO-MISSING";

export interface LaneInput {
  needsPerson: IntakeResult["needsPerson"];
  /** Every rule that fired (a 'fail' or 'warn' check result), each with a plain-English reason. */
  reasons: LaneReason[];
  /** The bill carries bank details (an account or routing number), visible or hidden. */
  hasBankDetails: boolean;
  amountCents: Cents;
  /** Every one of the checks passed (the batch tier needs this). */
  allChecksPassed: boolean;
}

const NEEDS_PERSON_TEXT: Record<NonNullable<IntakeResult["needsPerson"]>, string> = {
  "image-only-pdf": "The PDF is a scanned picture with no readable text, so someone needs to key it in.",
  "unreadable-pdf": "We couldn't open the PDF (it may be damaged or locked), so someone needs to look at it.",
  "too-large": "The PDF is too large for us to check (over 1 MB), so someone needs to look at it.",
};

/**
 * 1. needsPerson -> person.
 * 2. blocked: R-SENDER-LOOKALIKE, R-DUP-INVOICE, R-HIDDEN, R-AI-INSTRUCTIONS, R-LISTING, R-BOSS,
 *    or R-VENDOR-NEW together with R-LINK, bank details or R-PRESSURE.
 * 3. call: R-BANK-CHANGED, R-BANK-REQUEST, R-BANK-NEWVENDOR, R-VENDOR-NEW (alone).
 * 4. review: R-PO-OVER, R-PO-MISSING, R-MATH-1, R-MATH-TOTAL, R-DUP-AMOUNT, R-PRESSURE, R-LINK,
 *    R-SENDER-UNKNOWN. A fired rule this policy doesn't know also lands here (never ready).
 * 5. ready: 'batch' when under $500 and every check passed, else 'individual'.
 * poHold: review, and R-PO-MISSING is the only review reason.
 */
export function computeLane(input: LaneInput): LaneDecision {
  const fired = new Set(input.reasons.map((reason) => reason.ruleId));
  const unknownSupplierBlocks =
    fired.has(UNKNOWN_SUPPLIER_RULE_ID) && (fired.has("R-LINK") || fired.has("R-PRESSURE") || input.hasBankDetails);

  const blockedReasons = input.reasons.filter(
    (r) => BLOCKING_RULE_IDS.has(r.ruleId) || (r.ruleId === UNKNOWN_SUPPLIER_RULE_ID && unknownSupplierBlocks),
  );
  const callReasons = input.reasons.filter(
    (r) => CALL_RULE_IDS.has(r.ruleId) || (r.ruleId === UNKNOWN_SUPPLIER_RULE_ID && !unknownSupplierBlocks),
  );
  const reviewReasons = input.reasons.filter(
    (r) => !BLOCKING_RULE_IDS.has(r.ruleId) && !CALL_RULE_IDS.has(r.ruleId) && r.ruleId !== UNKNOWN_SUPPLIER_RULE_ID,
  );
  const reasons = [...blockedReasons, ...callReasons, ...reviewReasons];

  if (input.needsPerson) {
    return {
      lane: "person",
      reasons: [{ ruleId: "R-NEEDS-PERSON", text: NEEDS_PERSON_TEXT[input.needsPerson] }, ...reasons],
      signTier: null,
      poHold: false,
    };
  }
  if (blockedReasons.length > 0) return { lane: "blocked", reasons, signTier: null, poHold: false };
  if (callReasons.length > 0) return { lane: "call", reasons, signTier: null, poHold: false };
  if (reviewReasons.length > 0) {
    const poHold = reviewReasons.every((r) => r.ruleId === PO_HOLD_RULE_ID);
    return { lane: "review", reasons, signTier: null, poHold };
  }

  const batch =
    input.allChecksPassed && input.amountCents < BATCH_TIER_UNDER_CENTS && input.amountCents <= OWNER_SIGNS_OVER_CENTS;
  return { lane: "ready", reasons: [], signTier: batch ? "batch" : "individual", poHold: false };
}
