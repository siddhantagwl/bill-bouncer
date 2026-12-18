/**
 * The deterministic check engine and the lane function. Pure functions over intake + extraction +
 * seed data. OWNER: checks module.
 */
import { raiseLane } from "@/lib/domain/lanes";
import { dollarsToCents } from "@/lib/domain/money";
import type {
  Cents,
  CheckReport,
  ExtractedBill,
  IntakeResult,
  LaneDecision,
  PaymentDraft,
  PoMatchProposal,
  PoMatchVerdict,
} from "@/lib/domain/types";
import { BUSINESS, DEMO_TODAY, getVendor } from "@/lib/seed";
import { accountMatchesOnFile, billHasBankDetails, chooseReportedAccount, collectBillAccounts, evaluateBankAccountOnFile } from "./bank";
import { evaluateMathAddsUp, evaluateNoHiddenText, evaluateNoPayLink, evaluateNoPressure } from "./content";
import { evaluateNotPaidBefore } from "./duplicates";
import { computeLane } from "./lane";
import { evaluateMatchesOrder } from "./order";
import { checkSender } from "./sender";
import { evaluateKnownSupplier, evaluateSenderMatches } from "./supplier";
import type { CheckEvaluation, CheckInput, FiredRule, ModelFlags } from "./types";
import { resolveBillVendor } from "./vendor";

export type { CheckInput } from "./types";
export type { SenderVerdict } from "./sender";
export { checkSender } from "./sender";
export { verifyPoMatch, normalizePoNumber, resolvePurchaseOrderId } from "./order";
export {
  DUPLICATE_PAYMENT_RULE_ID,
  describeSessionPaymentMatch,
  findSessionPaymentForSameBill,
  isNearSameAmount,
  type SessionPaymentMatch,
  type SessionPaymentTarget,
} from "./duplicates";
export { accountMatchesOnFile, collectBillAccounts, compareAccountWithFile, type ComparableAccount } from "./bank";
export {
  BATCH_TIER_UNDER_CENTS,
  BLOCKING_RULE_IDS,
  CALL_RULE_IDS,
  computeLane,
  LANE_POLICY_VERSION,
  OWNER_SIGNS_OVER_CENTS,
  REVIEW_RULE_IDS,
  type LaneInput,
} from "./lane";
export { CHECK_ORDER, CHECK_QUESTIONS } from "./questions";
export { hiddenTextHasRealWords } from "./content";

/** What the bill is for: the extracted total, or (without an extraction) the largest amount printed on it. */
function billAmountCents(input: CheckInput): Cents {
  if (input.extracted) return dollarsToCents(input.extracted.total);
  return input.intake.moneyAmountsCents.reduce((largest, cents) => Math.max(largest, cents), 0);
}

function readModelFlags(input: CheckInput): ModelFlags {
  // The checks-only ablation must not read the extractor's judgment at all.
  if (input.ignoreModelFlags || !input.extracted) return null;
  return input.extracted.flags;
}

/** Runs all nine checks and decides the lane. Deterministic: the same inputs give the same report. */
export function runChecks(input: CheckInput): CheckReport {
  const { intake, extracted } = input;
  const billId = input.bill.id;
  const sessionDrafts = input.sessionDrafts ?? [];
  const today = input.today ?? DEMO_TODAY;
  const modelFlags = readModelFlags(input);
  const amountCents = billAmountCents(input);

  const sender = checkSender(intake);
  const resolution = resolveBillVendor(sender, extracted);
  const accounts = collectBillAccounts(intake, extracted);
  const hasBankDetails = billHasBankDetails(accounts, extracted);
  const payee = resolution.payee;
  const accountsMatchOnFile = payee !== null && accounts.every((account) => accountMatchesOnFile(account, payee));

  const evaluations: CheckEvaluation[] = [
    evaluateKnownSupplier({ resolution, sender, extracted, intake, modelFlags }),
    evaluateSenderMatches(sender),
    evaluateBankAccountOnFile({ resolution, accounts, hasBankDetails, modelFlags }),
    evaluateMatchesOrder({ billId, extracted, resolution, amountCents, accountsMatchOnFile, poMatch: input.poMatch ?? null, sessionDrafts }),
    evaluateNotPaidBefore({ billId, extracted, resolution, amountCents, today, sessionDrafts }),
    evaluateMathAddsUp(extracted, intake),
    evaluateNoHiddenText(intake, modelFlags),
    evaluateNoPayLink(intake, extracted, payee),
    evaluateNoPressure(modelFlags, BUSINESS.ownerName),
  ];
  const checks = evaluations.map((evaluation) => evaluation.result);

  const decision = computeLane({
    needsPerson: intake.needsPerson,
    reasons: evaluations.flatMap((evaluation) => evaluation.fired),
    hasBankDetails,
    amountCents,
    allChecksPassed: checks.every((check) => check.status === "pass"),
  });

  const reported = chooseReportedAccount(accounts);
  return {
    vendorId: payee?.id ?? null,
    vendorName: payee?.name ?? resolution.claimed?.name ?? cappedVendorName(extracted?.vendorName),
    amountCents,
    accountFingerprint: reported?.fingerprint ?? null,
    accountLast4: reported?.last4 ?? null,
    checks,
    decision,
  };
}

const MAX_VENDOR_NAME_CHARS = 80;

/** The supplier name as printed on the bill, for display only, collapsed to one capped line. */
function cappedVendorName(name: string | undefined): string | null {
  const oneLine = name?.replace(/\s+/g, " ").trim();
  if (!oneLine) return null;
  return oneLine.length > MAX_VENDOR_NAME_CHARS ? `${oneLine.slice(0, MAX_VENDOR_NAME_CHARS - 1)}\u2026` : oneLine;
}

// ---------------------------------------------------------------------------
// Re-checking a stored run against the session's payments
// ---------------------------------------------------------------------------

/** What a stored run keeps that the session-dependent checks need (no bill text). */
export interface StoredRunRecheckInput {
  billId: string;
  intake: Pick<IntakeResult, "sender" | "accounts">;
  extracted: ExtractedBill | null;
  /** The run's verified PO match, if any: it is verified again against the session's payments. */
  poMatch: (PoMatchProposal & PoMatchVerdict) | null;
  report: CheckReport;
  sessionDrafts: readonly PaymentDraft[];
  today?: string;
}

/**
 * Runs the two checks that depend on the session's other payments ("Does it match what we
 * ordered?" and "Have we already paid this?") again for a run that was checked earlier: under the
 * session lock (bills are checked in parallel, so another bill's payment may have been saved
 * meanwhile) and for a replayed run (recorded in another session). Only what the session's
 * payments change counts: each check is evaluated with and without them, a check whose result
 * differs gets the session-aware card result, and a rule that fires only because of the session
 * (and isn't on the run yet) is added and raises the lane. It never lowers a lane or removes a
 * reason. The payee is the stored report's supplier.
 */
export function recheckReportAgainstSessionDrafts(input: StoredRunRecheckInput): CheckReport {
  const { billId, intake, extracted, report, sessionDrafts } = input;
  if (report.decision.lane === "person") return report;
  const resolved = resolveBillVendor(checkSender(intake), extracted);
  const payee = report.vendorId ? getVendor(report.vendorId) : null;
  const resolution = { ...resolved, payee };
  const accounts = collectBillAccounts(intake, extracted);
  const accountsMatchOnFile = payee !== null && accounts.every((account) => accountMatchesOnFile(account, payee));
  const amountCents = report.amountCents;
  const today = input.today ?? DEMO_TODAY;

  const evaluateBoth = (drafts: readonly PaymentDraft[]): CheckEvaluation[] => [
    evaluateMatchesOrder({ billId, extracted, resolution, amountCents, accountsMatchOnFile, poMatch: input.poMatch, sessionDrafts: drafts }),
    evaluateNotPaidBefore({ billId, extracted, resolution, amountCents, today, sessionDrafts: drafts }),
  ];
  const withSession = evaluateBoth(sessionDrafts);
  const withoutSession = evaluateBoth([]);

  const changedBySession = withSession.filter((evaluation, index) => {
    const alone = withoutSession[index].result;
    return evaluation.result.ruleId !== alone.ruleId || evaluation.result.detail !== alone.detail;
  });
  if (changedBySession.length === 0) return report;
  const checks = report.checks.map((check) => changedBySession.find((evaluation) => evaluation.result.id === check.id)?.result ?? check);
  const firedWithoutSession = new Set(withoutSession.flatMap((evaluation) => evaluation.fired.map((rule) => rule.ruleId)));
  const alreadyOnRun = new Set(report.decision.reasons.map((reason) => reason.ruleId));
  const newlyFired: FiredRule[] = changedBySession
    .flatMap((evaluation) => evaluation.fired)
    .filter((rule) => !firedWithoutSession.has(rule.ruleId) && !alreadyOnRun.has(rule.ruleId));
  return { ...report, checks, decision: raiseDecisionForRules(report.decision, newlyFired, amountCents) };
}

function raiseDecisionForRules(decision: LaneDecision, rules: FiredRule[], amountCents: Cents): LaneDecision {
  if (rules.length === 0) return decision;
  const laneForRules = computeLane({ needsPerson: null, reasons: rules, hasBankDetails: false, amountCents, allChecksPassed: false }).lane;
  const lane = raiseLane(decision.lane, laneForRules);
  return {
    lane,
    reasons: [...decision.reasons, ...rules],
    signTier: lane === "ready" ? decision.signTier : null,
    // No agent runs after this, so nothing could clear a hold any more.
    poHold: false,
  };
}
