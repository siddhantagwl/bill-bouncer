/**
 * The nine checks, in the order they appear on a bill's card, with the question the owner reads.
 */
import type { CheckId, CheckResult } from "@/lib/domain/types";
import type { RuleId } from "./types";

export const CHECK_ORDER: readonly CheckId[] = [
  "known-supplier",
  "sender-matches",
  "bank-account-on-file",
  "matches-order",
  "not-paid-before",
  "math-adds-up",
  "no-hidden-text",
  "no-pay-link",
  "no-pressure",
];

export const CHECK_QUESTIONS: Record<CheckId, string> = {
  "known-supplier": "Is this a supplier we use?",
  "sender-matches": "Did it come from their usual address?",
  "bank-account-on-file": "Same bank account as before?",
  "matches-order": "Does it match what we ordered and received?",
  "not-paid-before": "Have we already paid this?",
  "math-adds-up": "Do the numbers add up?",
  "no-hidden-text": "Anything hidden from you?",
  "no-pay-link": "Normal way to pay?",
  "no-pressure": "Any pressure or impersonation?",
};

/** One check's card line; the question comes from CHECK_QUESTIONS. */
export function makeCheckResult(id: CheckId, status: CheckResult["status"], ruleId: RuleId, detail: string): CheckResult {
  return { id, question: CHECK_QUESTIONS[id], status, ruleId, detail };
}
