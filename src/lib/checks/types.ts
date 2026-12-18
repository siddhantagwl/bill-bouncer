/**
 * Types shared inside the check engine.
 */
import type {
  CheckResult,
  ExtractedBill,
  IncomingBill,
  IntakeResult,
  LaneReason,
  PaymentDraft,
  PoMatchProposal,
  PoMatchVerdict,
  Vendor,
} from "@/lib/domain/types";

export interface CheckInput {
  bill: IncomingBill;
  intake: IntakeResult;
  /** Null when extraction failed or the bill was unreadable. */
  extracted: ExtractedBill | null;
  /** A PO match proposed by the agent and already verified by verifyPoMatch(). Only this can clear a PO hold. */
  poMatch?: (PoMatchProposal & PoMatchVerdict) | null;
  /** Ablation 'checks-only': ignore the extractor's judgment flags. */
  ignoreModelFlags?: boolean;
  /** 'Today' for date-window rules (YYYY-MM-DD). Defaults to DEMO_TODAY. */
  today?: string;
  /**
   * Every payment draft already in the session (any bill, any status). Past paid bills don't know
   * about this week's payments, so these catch the same invoice, the same delivery or an extra
   * regular bill coming in twice. Drafts for this bill itself and rejected drafts are ignored.
   */
  sessionDrafts?: readonly PaymentDraft[];
}

/** The stable rule ids. Pass results of checks without a listed pass rule use a '-0' id. */
export type RuleId =
  | "R-VENDOR-1"
  | "R-VENDOR-NEW"
  | "R-LISTING"
  | "R-SENDER-1"
  | "R-SENDER-LOOKALIKE"
  | "R-SENDER-UNKNOWN"
  | "R-SENDER-NONE"
  | "R-BANK-1"
  | "R-BANK-CHANGED"
  | "R-BANK-NEWVENDOR"
  | "R-BANK-REQUEST"
  | "R-PO-1"
  | "R-PO-RECURRING"
  | "R-PO-MATCHED"
  | "R-PO-OVER"
  | "R-PO-MISSING"
  | "R-DUP-INVOICE"
  | "R-DUP-AMOUNT"
  | "R-DUP-DRAFT"
  | "R-DUP-0"
  | "R-MATH-1"
  | "R-MATH-TOTAL"
  | "R-MATH-0"
  | "R-HIDDEN"
  | "R-AI-INSTRUCTIONS"
  | "R-HIDDEN-0"
  | "R-LINK"
  | "R-LINK-0"
  | "R-PRESSURE"
  | "R-BOSS"
  | "R-PRESSURE-0"
  | "R-NEEDS-PERSON";

/** A rule that fired (fail or warn), with the owner-facing reason. */
export interface FiredRule extends LaneReason {
  ruleId: RuleId;
}

/** One check's card result plus every rule it fired (one check can fire more than one rule). */
export interface CheckEvaluation {
  result: CheckResult;
  fired: FiredRule[];
}

/** The extractor's judgment flags, or null when they must not be read (ablation, or no extraction). */
export type ModelFlags = ExtractedBill["flags"] | null;

/**
 * Who the bill is from.
 * - `payee`: the supplier we would pay. Set only when the sender's address is theirs, or when a
 *   bill without an email names them. A lookalike sender never gets a payee.
 * - `claimed`: for context only (naming the supplier a bill claims to be or imitates). Never used
 *   for payment.
 */
export interface VendorResolution {
  payee: Vendor | null;
  claimed: Vendor | null;
  how: "sender-domain" | "name-without-email" | "lookalike" | "claimed-name" | "unknown";
}

/** Bank details found on the bill, from the extraction or from intake. */
export interface BillAccount {
  routingNumber: string | null;
  /** Digits only. May be partial (e.g. only the last 4) when the bill masks it. */
  accountNumber: string;
  fingerprint: string | null;
  last4: string;
  abaValid: boolean | null;
  source: "extraction" | "email" | "pdf";
  hidden: boolean;
}
