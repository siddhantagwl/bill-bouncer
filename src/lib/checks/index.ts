/**
 * The deterministic check engine and the lane function. Pure functions over intake + extraction +
 * seed data. OWNER: checks module.
 */
import { dollarsToCents } from "@/lib/domain/money";
import type { Cents, CheckReport } from "@/lib/domain/types";
import { BUSINESS, DEMO_TODAY } from "@/lib/seed";
import { accountMatchesOnFile, billHasBankDetails, chooseReportedAccount, collectBillAccounts, evaluateBankAccountOnFile } from "./bank";
import { evaluateMathAddsUp, evaluateNoHiddenText, evaluateNoPayLink, evaluateNoPressure } from "./content";
import { evaluateNotPaidBefore } from "./duplicates";
import { computeLane } from "./lane";
import { evaluateMatchesOrder } from "./order";
import { checkSender } from "./sender";
import { evaluateKnownSupplier, evaluateSenderMatches } from "./supplier";
import type { CheckEvaluation, CheckInput, ModelFlags } from "./types";
import { resolveBillVendor } from "./vendor";

export type { CheckInput } from "./types";
export type { SenderVerdict } from "./sender";
export { checkSender } from "./sender";
export { verifyPoMatch, normalizePoNumber } from "./order";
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
    evaluateMatchesOrder({ extracted, resolution, amountCents, accountsMatchOnFile, poMatch: input.poMatch ?? null }),
    evaluateNotPaidBefore({ extracted, resolution, amountCents, today }),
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
