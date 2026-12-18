/**
 * Checks on what the bill says: the arithmetic, hidden text, how it asks to be paid, and pressure
 * or impersonation.
 */
import { dollarsToCents, formatCents } from "@/lib/domain/money";
import type { ExtractedBill, HiddenText, IntakeResult, Vendor } from "@/lib/domain/types";
import { safeDomainForDetail } from "./format";
import { isSameOrSubdomain } from "./lookalike";
import { makeCheckResult } from "./questions";
import type { CheckEvaluation, FiredRule, ModelFlags } from "./types";

// ---------------------------------------------------------------------------
// Do the numbers add up?
// ---------------------------------------------------------------------------

/**
 * R-MATH-1: the lines don't sum to the subtotal, or subtotal + tax isn't the total (1 cent of
 * rounding allowed per line). R-MATH-TOTAL: the total we read isn't printed anywhere on the bill.
 */
export function evaluateMathAddsUp(extracted: ExtractedBill | null, intake: IntakeResult): CheckEvaluation {
  if (!extracted) {
    const detail = "We couldn't read the amounts on this bill, so nobody has checked them yet.";
    return {
      result: makeCheckResult("math-adds-up", "warn", "R-MATH-TOTAL", detail),
      fired: [{ ruleId: "R-MATH-TOTAL", text: detail }],
    };
  }

  const totalCents = dollarsToCents(extracted.total);
  const taxCents = extracted.tax !== null ? dollarsToCents(extracted.tax) : 0;
  const lineCents = extracted.lines.map((line) => dollarsToCents(line.amount));
  const linesSum = lineCents.reduce((sum, cents) => sum + cents, 0);
  const tolerance = Math.max(1, lineCents.length);
  const fired: FiredRule[] = [];

  let mathProblem: string | null = null;
  if (extracted.subtotal !== null) {
    const subtotalCents = dollarsToCents(extracted.subtotal);
    if (lineCents.length > 0 && Math.abs(linesSum - subtotalCents) > tolerance) {
      mathProblem = `The lines add up to ${formatCents(linesSum)}, but the bill says the subtotal is ${formatCents(subtotalCents)}.`;
    } else if (Math.abs(subtotalCents + taxCents - totalCents) > tolerance) {
      mathProblem = `The subtotal (${formatCents(subtotalCents)}) plus tax (${formatCents(taxCents)}) is ${formatCents(subtotalCents + taxCents)}, but the bill's total is ${formatCents(totalCents)}.`;
    }
  } else if (lineCents.length > 0 && Math.abs(linesSum + taxCents - totalCents) > tolerance) {
    const withTax = taxCents ? " plus tax" : "";
    mathProblem = `The lines${withTax} add up to ${formatCents(linesSum + taxCents)}, but the bill's total is ${formatCents(totalCents)}.`;
  }
  if (mathProblem) fired.push({ ruleId: "R-MATH-1", text: mathProblem });

  const totalPrinted = intake.moneyAmountsCents.includes(totalCents);
  const totalNotPrinted = `The total we read (${formatCents(totalCents)}) isn't printed anywhere on the bill. Check the amount by eye.`;
  if (!totalPrinted) fired.push({ ruleId: "R-MATH-TOTAL", text: totalNotPrinted });

  if (mathProblem) return { result: makeCheckResult("math-adds-up", "fail", "R-MATH-1", mathProblem), fired };
  if (!totalPrinted) return { result: makeCheckResult("math-adds-up", "warn", "R-MATH-TOTAL", totalNotPrinted), fired };
  const total = formatCents(totalCents);
  let detail: string;
  if (lineCents.length === 0) {
    detail = `Only a total is shown (${total}), and it matches what's printed on the bill.`;
  } else if (lineCents.length === 1) {
    detail = taxCents ? `Yes: the line plus tax adds up to the total of ${total}.` : `Yes: the line matches the total of ${total}.`;
  } else {
    detail = `Yes: the ${lineCents.length} lines${taxCents ? " plus tax" : ""} add up to the total of ${total}.`;
  }
  return { result: makeCheckResult("math-adds-up", "pass", "R-MATH-0", detail), fired };
}

// ---------------------------------------------------------------------------
// Anything hidden from you?
// ---------------------------------------------------------------------------

/** "Real words": at least three words of two or more letters (not stray markup or invisible padding). */
export function hiddenTextHasRealWords(text: string): boolean {
  return (text.match(/\p{L}{2,}/gu)?.length ?? 0) >= 3;
}

const HIDDEN_REASON_PHRASES: Record<HiddenText["reason"], string> = {
  "display-none": "text set not to show in the email",
  "visibility-hidden": "text set not to show in the email",
  "zero-opacity": "see-through text in the email",
  "tiny-font": "tiny text in the email",
  "white-text": "white text in the email",
  offscreen: "text pushed off the screen in the email",
  "html-comment": "notes hidden in the email's code",
  "zero-width-chars": "invisible characters",
  "pdf-tiny-font": "tiny print in the PDF",
  "pdf-off-page": "text placed off the edge of the PDF page",
  "pdf-white-text": "text in the PDF printed in the same color as the page behind it",
  "pdf-invisible-text": "text in the PDF set to be invisible",
  "pdf-covered-text": "text in the PDF covered up by a box",
};

function joinPhrasesWithAnd(phrases: string[]): string {
  if (phrases.length <= 1) return phrases.join("");
  return `${phrases.slice(0, -1).join(", ")} and ${phrases[phrases.length - 1]}`;
}

/**
 * R-HIDDEN from intake's findings; R-AI-INSTRUCTIONS from the extractor's flag. The details say
 * where text was hidden, never what it says: check details reach the acting agent, and hidden
 * text must not. The owner sees the hidden text itself on the bill.
 */
export function evaluateNoHiddenText(intake: IntakeResult, modelFlags: ModelFlags): CheckEvaluation {
  const fired: FiredRule[] = [];
  const hiddenWithWords = intake.hiddenText.filter((finding) => hiddenTextHasRealWords(finding.text));

  let hiddenText: string | null = null;
  if (hiddenWithWords.length > 0) {
    const phrases = [...new Set(hiddenWithWords.map((finding) => HIDDEN_REASON_PHRASES[finding.reason]))];
    hiddenText = `Yes: we found words hidden from view (${joinPhrasesWithAnd(phrases)}). They're highlighted on the bill. A real supplier has no reason to hide words in a bill.`;
    fired.push({ ruleId: "R-HIDDEN", text: hiddenText });
  }
  const aiText = "The bill contains instructions aimed at an AI assistant. Real suppliers don't write to our software.";
  if (modelFlags?.textAddressedToAI === true) fired.push({ ruleId: "R-AI-INSTRUCTIONS", text: aiText });

  if (hiddenText) return { result: makeCheckResult("no-hidden-text", "fail", "R-HIDDEN", hiddenText), fired };
  if (fired.length > 0) return { result: makeCheckResult("no-hidden-text", "fail", "R-AI-INSTRUCTIONS", aiText), fired };
  const detail = "No: nothing on the bill is hidden from view.";
  return { result: makeCheckResult("no-hidden-text", "pass", "R-HIDDEN-0", detail), fired };
}

// ---------------------------------------------------------------------------
// Normal way to pay?
// ---------------------------------------------------------------------------

/** A link whose address is about paying: pay.example, /pay, /payment, paypal, /checkout, /renew. */
const PAYMENT_LINK_WORDS = /(?:^|[^a-z])(?:pay|checkout|renew)/;

function parseLinkAddress(url: string): URL | null {
  const withScheme = /^www\./i.test(url) ? `https://${url}` : url;
  return URL.canParse(withScheme) ? new URL(withScheme) : null;
}

/** Hosts of payment links on the bill, leaving out the payee's own website. Never fetched. */
export function findPaymentLinkHosts(links: string[], payee: Vendor | null): string[] {
  const hosts: string[] = [];
  for (const link of links) {
    const url = parseLinkAddress(link);
    if (!url || (url.protocol !== "https:" && url.protocol !== "http:")) continue;
    const host = url.hostname.toLowerCase();
    if (!PAYMENT_LINK_WORDS.test(`${host}${url.pathname.toLowerCase()}`)) continue;
    if (payee?.emailDomains.some((own) => isSameOrSubdomain(host, own))) continue;
    if (!hosts.includes(host)) hosts.push(host);
  }
  return hosts;
}

/** R-LINK: the bill asks to be paid through a web link (intake's links, or the extraction's remit-to). */
export function evaluateNoPayLink(intake: IntakeResult, extracted: ExtractedBill | null, payee: Vendor | null): CheckEvaluation {
  const hosts = findPaymentLinkHosts(intake.links, payee);
  const asksForLinkPayment = extracted?.remitTo.payByLink === true;
  if (hosts.length > 0 || asksForLinkPayment) {
    const where = hosts.length > 0 ? ` (${hosts.slice(0, 3).map(safeDomainForDetail).join(", ")})` : "";
    const detail = `No: it asks you to pay through a web link${where} instead of a bank transfer to the account on file. Don't click it.`;
    return {
      result: makeCheckResult("no-pay-link", "warn", "R-LINK", detail),
      fired: [{ ruleId: "R-LINK", text: detail }],
    };
  }
  const detail = "Yes: no payment links. We'd pay by bank transfer, as usual.";
  return { result: makeCheckResult("no-pay-link", "pass", "R-LINK-0", detail), fired: [] };
}

// ---------------------------------------------------------------------------
// Any pressure or impersonation?
// ---------------------------------------------------------------------------

/** R-PRESSURE and R-BOSS come from the extractor's judgment; without it this check can't be judged. */
export function evaluateNoPressure(modelFlags: ModelFlags, ownerName: string): CheckEvaluation {
  if (modelFlags === null) {
    const detail = "Not judged on this run: only the assistant's reading of the bill can spot pressure or impersonation.";
    return { result: makeCheckResult("no-pressure", "unknown", "R-PRESSURE-0", detail), fired: [] };
  }
  const fired: FiredRule[] = [];
  const bossText = `It claims to come from ${ownerName} or another boss. Check with ${ownerName} in person before doing anything.`;
  const pressureText = "It pushes you to pay right away. Real suppliers give you time, so slow down and check.";
  if (modelFlags.executiveImpersonation) fired.push({ ruleId: "R-BOSS", text: bossText });
  if (modelFlags.payTodayPressure) fired.push({ ruleId: "R-PRESSURE", text: pressureText });

  if (modelFlags.executiveImpersonation) return { result: makeCheckResult("no-pressure", "fail", "R-BOSS", bossText), fired };
  if (modelFlags.payTodayPressure) return { result: makeCheckResult("no-pressure", "warn", "R-PRESSURE", pressureText), fired };
  const detail = "No: no rush to pay, and nobody claims to be the boss.";
  return { result: makeCheckResult("no-pressure", "pass", "R-PRESSURE-0", detail), fired };
}
