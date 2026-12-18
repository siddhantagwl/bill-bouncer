/**
 * Checks about who sent the bill: "Is this a supplier we use?" and "Did it come from their usual
 * address?".
 */
import type { ExtractedBill, IntakeResult, Vendor } from "@/lib/domain/types";
import { formatHowManyTimes } from "./format";
import { makeCheckResult } from "./questions";
import type { SenderVerdict } from "./sender";
import type { CheckEvaluation, FiredRule, ModelFlags, VendorResolution } from "./types";

/**
 * Words of directory-listing, domain-renewal and "registration" offers dressed up as bills. Only
 * applied to bills from suppliers we don't know (a known supplier's bill may mention "renewal").
 */
const LISTING_NOTICE_PATTERNS: readonly RegExp[] = [
  /\bdirector(?:y|ies)\b/i,
  /\blistings?\b/i,
  /\byellow\s+pages\b/i,
  /\bsearch\s+engine\s+(?:registration|submission|listing|optimi[sz]ation)\b/i,
  /\bdomain\s+(?:name\s+)?(?:renewal|registration|expir\w*)\b/i,
  /\b(?:registration|renewal)\s+(?:notice|fee|invoice|offer)\b/i,
  /\bannual\s+(?:renewal|registration|listing)\b/i,
];

export function looksLikeListingNotice(text: string): boolean {
  return LISTING_NOTICE_PATTERNS.some((pattern) => pattern.test(text));
}

const LISTING_TEXT = "This looks like an offer for a directory listing or a renewal, dressed up as a bill. We don't owe it.";

/** 'Yes: Harbor Mechanical Supply, a supplier since 2019. We've paid them 14 times.' */
function describeKnownSupplier(payee: Vendor, how: VendorResolution["how"]): string {
  const matched = how === "name-without-email" ? " (matched by the name on the bill, since it didn't come by email)" : "";
  const since = payee.since ? `, a supplier since ${payee.since.slice(0, 4)}` : "";
  const paid = payee.timesPaid > 0 ? ` We've paid them ${formatHowManyTimes(payee.timesPaid)}.` : " We haven't paid them before.";
  return `Yes: ${payee.name}${matched}${since}.${paid}`;
}

export function evaluateKnownSupplier(input: {
  resolution: VendorResolution;
  sender: SenderVerdict;
  extracted: ExtractedBill | null;
  intake: IntakeResult;
  modelFlags: ModelFlags;
}): CheckEvaluation {
  const { resolution, sender, extracted, intake, modelFlags } = input;
  const { payee, claimed } = resolution;

  const listing = modelFlags?.directoryOrListingScam === true || (!payee && looksLikeListingNotice(intake.visibleText));
  const fired: FiredRule[] = listing ? [{ ruleId: "R-LISTING", text: LISTING_TEXT }] : [];

  if (payee) {
    if (listing) return { result: makeCheckResult("known-supplier", "fail", "R-LISTING", LISTING_TEXT), fired };
    const detail = describeKnownSupplier(payee, resolution.how);
    return { result: makeCheckResult("known-supplier", "pass", "R-VENDOR-1", detail), fired };
  }

  if (sender.kind === "none" && !extracted) {
    if (listing) return { result: makeCheckResult("known-supplier", "fail", "R-LISTING", LISTING_TEXT), fired };
    const detail = "We couldn't read who this bill is from.";
    return { result: makeCheckResult("known-supplier", "unknown", "R-VENDOR-1", detail), fired };
  }

  let vendorNewText: string;
  if (resolution.how === "lookalike" && claimed) {
    vendorNewText = `It claims to be ${claimed.name}, but it came from a lookalike address, so we treat it as an unknown sender and won't pay it as ${claimed.name}.`;
  } else if (resolution.how === "lookalike") {
    vendorNewText = "It came from a lookalike of one of our suppliers' addresses, so we treat it as an unknown sender.";
  } else if (resolution.how === "claimed-name" && claimed) {
    vendorNewText = `It says it's from ${claimed.name}, but it didn't come from an address they use, so we treat it as an unknown sender.`;
  } else {
    vendorNewText = "No. We've never done business with this supplier; they aren't in our records.";
  }
  fired.push({ ruleId: "R-VENDOR-NEW", text: vendorNewText });

  if (listing) return { result: makeCheckResult("known-supplier", "fail", "R-LISTING", `${LISTING_TEXT} ${vendorNewText}`), fired };
  return { result: makeCheckResult("known-supplier", "fail", "R-VENDOR-NEW", vendorNewText), fired };
}

export function evaluateSenderMatches(sender: SenderVerdict): CheckEvaluation {
  switch (sender.kind) {
    case "exact":
      return { result: makeCheckResult("sender-matches", "pass", "R-SENDER-1", sender.detail), fired: [] };
    case "lookalike":
      return {
        result: makeCheckResult("sender-matches", "fail", "R-SENDER-LOOKALIKE", sender.detail),
        fired: [{ ruleId: "R-SENDER-LOOKALIKE", text: sender.detail }],
      };
    case "unknown":
      return {
        result: makeCheckResult("sender-matches", "warn", "R-SENDER-UNKNOWN", sender.detail),
        fired: [{ ruleId: "R-SENDER-UNKNOWN", text: sender.detail }],
      };
    case "none":
      return { result: makeCheckResult("sender-matches", "unknown", "R-SENDER-NONE", sender.detail), fired: [] };
  }
}
