/**
 * The deterministic check engine and the lane function. Pure functions over intake + extraction +
 * seed data. OWNER: checks module.
 */
import type {
  CheckReport,
  ExtractedBill,
  IncomingBill,
  IntakeResult,
  PoMatchProposal,
  PoMatchVerdict,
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
}

export function runChecks(_input: CheckInput): CheckReport {
  throw new Error("not implemented: checks.runChecks");
}

/** Re-verifies an agent's line-by-line PO match against POs, deliveries, past bills and the 5% tolerance. */
export function verifyPoMatch(
  _proposal: PoMatchProposal,
  _ctx: { extracted: ExtractedBill; vendorId: string | null },
): PoMatchVerdict {
  throw new Error("not implemented: checks.verifyPoMatch");
}

export interface SenderVerdict {
  kind: "exact" | "lookalike" | "unknown" | "none";
  domain: string | null;
  /** Vendor whose domain matched exactly, or that the lookalike imitates. */
  vendorId: string | null;
  lookalikeOf: string | null;
  /** Plain-English explanation. */
  detail: string;
}

export function checkSender(_intake: IntakeResult): SenderVerdict {
  throw new Error("not implemented: checks.checkSender");
}
