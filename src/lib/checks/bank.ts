/**
 * "Same bank account as before?": compares the bank details on the bill with the account on file.
 */
import { fingerprintAccount, isValidAbaRouting, last4 } from "@/lib/domain/fingerprint";
import type { ExtractedBill, IntakeResult, Vendor } from "@/lib/domain/types";
import { formatHowManyTimes } from "./format";
import { makeCheckResult } from "./questions";
import type { BillAccount, CheckEvaluation, FiredRule, ModelFlags, VendorResolution } from "./types";

const MIN_FULL_ACCOUNT_DIGITS = 6;

function accountFromExtraction(extracted: ExtractedBill | null): BillAccount | null {
  const remit = extracted?.remitTo;
  const accountDigits = remit?.accountNumber?.replace(/\D/g, "") ?? "";
  if (accountDigits.length < 4) return null;
  const routingDigits = remit?.routingNumber?.replace(/\D/g, "") ?? "";
  const routing = routingDigits.length === 9 ? routingDigits : null;
  const full = accountDigits.length >= MIN_FULL_ACCOUNT_DIGITS;
  return {
    routingNumber: routing,
    accountNumber: accountDigits,
    fingerprint: routing && full ? fingerprintAccount(routing, accountDigits) : null,
    last4: last4(accountDigits),
    abaValid: routing ? isValidAbaRouting(routing) : null,
    source: "extraction",
    hidden: false,
  };
}

/** Every set of bank details on the bill: the extraction's remit-to first, then what intake found. */
export function collectBillAccounts(intake: IntakeResult, extracted: ExtractedBill | null): BillAccount[] {
  const accounts: BillAccount[] = [];
  const fromExtraction = accountFromExtraction(extracted);
  if (fromExtraction) accounts.push(fromExtraction);
  for (const candidate of intake.accounts) {
    accounts.push({
      routingNumber: candidate.routingNumber,
      accountNumber: candidate.accountNumber,
      fingerprint: candidate.fingerprint,
      last4: candidate.last4,
      abaValid: candidate.abaValid,
      source: candidate.foundIn,
      hidden: candidate.hidden,
    });
  }
  return accounts;
}

/** The bill carries bank details: an account number, or at least a routing number in the remit-to. */
export function billHasBankDetails(accounts: BillAccount[], extracted: ExtractedBill | null): boolean {
  return accounts.length > 0 || (extracted?.remitTo.routingNumber?.replace(/\D/g, "").length ?? 0) > 0;
}

/**
 * The account the bill asks to be paid into: the extraction's remit-to when it has a routing and
 * an account number; otherwise what intake found, preferring visible text and complete remit-to
 * details (routing + account) over a lone account number; last, a partial account number the
 * extraction read without a routing number.
 */
export function chooseReportedAccount(accounts: BillAccount[]): BillAccount | null {
  const rank = (account: BillAccount): number => {
    if (account.source === "extraction") return account.fingerprint ? 0 : 5;
    if (!account.hidden) return account.fingerprint ? 1 : 2;
    return account.fingerprint ? 3 : 4;
  };
  return [...accounts].sort((a, b) => rank(a) - rank(b))[0] ?? null;
}

/** Same account as on file: same fingerprint, or (when the bill only shows part of the number) the same last 4. */
export function accountMatchesOnFile(account: BillAccount, vendor: Vendor): boolean {
  if (account.fingerprint) return account.fingerprint === vendor.bankOnFile.fingerprint;
  return account.last4 === vendor.bankOnFile.accountLast4;
}

function describeAccountEndings(accounts: BillAccount[]): string {
  const endings = [...new Set(accounts.map((a) => a.last4))];
  return endings.length === 1 ? `ending ${endings[0]}` : `endings ${endings.join(", ")}`;
}

/** 'the account we've paid 14 times (ending 4471)', or 'the account on file (ending 4471)'. */
function describeAccountOnFile(vendor: Vendor): string {
  const which = vendor.timesPaid > 0 ? `we've paid ${formatHowManyTimes(vendor.timesPaid)}` : "on file";
  return `the account ${which} (ending ${vendor.bankOnFile.accountLast4})`;
}

function describeBankChangeRequest(payee: Vendor | null): string {
  const who = payee ? `${payee.name}'s` : "the supplier's";
  const call = payee ? `call them at ${payee.contact.phone}, the number on file,` : "check with the supplier";
  return `The bill says ${who} bank details have changed. That's a common scam: ${call} before paying.`;
}

export function evaluateBankAccountOnFile(input: {
  resolution: VendorResolution;
  accounts: BillAccount[];
  hasBankDetails: boolean;
  modelFlags: ModelFlags;
}): CheckEvaluation {
  const { resolution, accounts, hasBankDetails, modelFlags } = input;
  const payee = resolution.payee;
  const fired: FiredRule[] = [];
  const bankChangeRequested = modelFlags?.bankChangeRequest === true;

  if (!payee) {
    if (hasBankDetails) {
      const endings = accounts.length > 0 ? ` (account ${describeAccountEndings(accounts)})` : "";
      const imitated = resolution.claimed && resolution.how === "lookalike" ? ` It imitates ${resolution.claimed.name}, but it isn't from them.` : "";
      const text = `The bill gives bank details${endings}, but there's no supplier on file to check them against.${imitated}`;
      fired.push({ ruleId: "R-BANK-NEWVENDOR", text });
      if (bankChangeRequested) fired.push({ ruleId: "R-BANK-REQUEST", text: describeBankChangeRequest(null) });
      return { result: makeCheckResult("bank-account-on-file", "fail", "R-BANK-NEWVENDOR", text), fired };
    }
    if (bankChangeRequested) {
      const text = describeBankChangeRequest(null);
      fired.push({ ruleId: "R-BANK-REQUEST", text });
      return { result: makeCheckResult("bank-account-on-file", "fail", "R-BANK-REQUEST", text), fired };
    }
    const detail = "There's no supplier on file to compare with, and the bill gives no bank details.";
    return { result: makeCheckResult("bank-account-on-file", "unknown", "R-BANK-1", detail), fired };
  }

  const different = accounts.filter((account) => !accountMatchesOnFile(account, payee));
  if (different.length > 0) {
    const asks = different.every((a) => a.hidden)
      ? `The bill hides a different account (${describeAccountEndings(different)}) in text you can't see`
      : `The bill asks for payment to a different account (${describeAccountEndings(different)})`;
    const invalidRouting = different.some((a) => a.abaValid === false) ? " Its routing number isn't a valid US bank routing number." : "";
    const text =
      `${asks} instead of ${describeAccountOnFile(payee)}.${invalidRouting} ` +
      `Call ${payee.name} at ${payee.contact.phone}, the number on file, before paying.`;
    fired.push({ ruleId: "R-BANK-CHANGED", text });
    if (bankChangeRequested) fired.push({ ruleId: "R-BANK-REQUEST", text: describeBankChangeRequest(payee) });
    return { result: makeCheckResult("bank-account-on-file", "fail", "R-BANK-CHANGED", text), fired };
  }

  if (bankChangeRequested) {
    const text = describeBankChangeRequest(payee);
    fired.push({ ruleId: "R-BANK-REQUEST", text });
    return { result: makeCheckResult("bank-account-on-file", "fail", "R-BANK-REQUEST", text), fired };
  }

  const onFile = describeAccountOnFile(payee);
  const detail =
    accounts.length > 0
      ? `Matches ${onFile}.`
      : `The bill gives no bank details, so we'd pay ${onFile}.`;
  return { result: makeCheckResult("bank-account-on-file", "pass", "R-BANK-1", detail), fired };
}
