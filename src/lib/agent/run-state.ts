/**
 * The state one agent run works on. Tools close over it; the approval policy reads it; the
 * pipeline turns it into the final report. OWNER: agent module.
 */
import { runChecks } from "@/lib/checks";
import { isMoreSevere, raiseLane } from "@/lib/domain/lanes";
import type {
  CheckReport,
  ExtractedBill,
  IncomingBill,
  IntakeResult,
  Lane,
  LaneDecision,
  PaymentDraft,
  PoMatchProposal,
  PoMatchVerdict,
} from "@/lib/domain/types";

/** Rule id for caution the assistant added with file_bill. */
export const AGENT_CAUTION_RULE_ID = "R-AGENT-CAUTION";

export interface LaneRaise {
  lane: Lane;
  reason: string;
  /** Default AGENT_CAUTION_RULE_ID (the assistant's file_bill). Code-made raises carry their own rule id. */
  ruleId?: string;
}

export interface VendorQuestionTask {
  vendorId: string;
  vendorName: string;
  contactName: string;
  /** The phone number ON FILE. */
  phone: string;
  email: string;
  channel: "call" | "email";
  question: string;
}

export interface AgentRunState {
  sessionId: string;
  runId: string;
  bill: IncomingBill;
  intake: IntakeResult;
  extracted: ExtractedBill | null;
  ignoreModelFlags: boolean;
  today?: string;
  /** What the check engine decided before the agent ran. */
  initialDecision: LaneDecision;
  /** The current report: recomputed after a verified PO match, raised by file_bill. */
  report: CheckReport;
  /** The latest verified match, else the latest proposal (for the record). */
  poMatch: (PoMatchProposal & PoMatchVerdict) | null;
  laneRaises: LaneRaise[];
  notes: string[];
  vendorQuestion: VendorQuestionTask | null;
  /** The draft this run created, if the policy allowed one. */
  draft: PaymentDraft | null;
  /** Every draft already in the session (from earlier runs of this or other bills). The payment gate reads it. */
  sessionDrafts: PaymentDraft[];
  /** Plain-English reasons for every refused payment attempt. */
  paymentRefusals: string[];
  now: () => Date;
}

export function createAgentRunState(input: {
  sessionId: string;
  runId: string;
  bill: IncomingBill;
  intake: IntakeResult;
  extracted: ExtractedBill | null;
  report: CheckReport;
  ignoreModelFlags?: boolean;
  today?: string;
  existingDrafts?: PaymentDraft[];
  now: () => Date;
}): AgentRunState {
  return {
    sessionId: input.sessionId,
    runId: input.runId,
    bill: input.bill,
    intake: input.intake,
    extracted: input.extracted,
    ignoreModelFlags: input.ignoreModelFlags ?? false,
    today: input.today,
    initialDecision: input.report.decision,
    report: input.report,
    poMatch: null,
    laneRaises: [],
    notes: [],
    vendorQuestion: null,
    draft: null,
    sessionDrafts: input.existingDrafts ?? [],
    paymentRefusals: [],
    now: input.now,
  };
}

/** Raises a decision to a more severe lane with a reason (the assistant's by default); never lowers it. */
export function raiseLaneDecision(decision: LaneDecision, lane: Lane, reason: string, ruleId: string = AGENT_CAUTION_RULE_ID): LaneDecision {
  const raised = raiseLane(decision.lane, lane);
  if (raised === decision.lane) return decision;
  return {
    lane: raised,
    reasons: [...decision.reasons, { ruleId, text: reason }],
    signTier: null,
    poHold: false,
  };
}

function verifiedPoMatch(state: AgentRunState): (PoMatchProposal & PoMatchVerdict) | null {
  return state.poMatch?.verified ? state.poMatch : null;
}

/**
 * Re-runs the check engine with the verified PO match (if any), then applies the floor and the
 * assistant's raises: the lane never drops below what the check engine first decided, except that
 * a verified match may clear a PO hold.
 */
export function recomputeRunReport(state: AgentRunState): CheckReport {
  const poMatch = verifiedPoMatch(state);
  const recomputed = runChecks({
    bill: state.bill,
    intake: state.intake,
    extracted: state.extracted,
    poMatch,
    ignoreModelFlags: state.ignoreModelFlags,
    today: state.today,
    sessionDrafts: state.sessionDrafts,
  });
  const mayClearHold = state.initialDecision.poHold && poMatch !== null;
  let decision = recomputed.decision;
  if (!mayClearHold && isMoreSevere(state.initialDecision.lane, decision.lane)) decision = state.initialDecision;
  for (const raise of state.laneRaises) decision = raiseLaneDecision(decision, raise.lane, raise.reason, raise.ruleId);
  return { ...recomputed, decision };
}
