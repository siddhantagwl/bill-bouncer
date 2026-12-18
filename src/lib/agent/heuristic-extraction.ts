/**
 * OFFLINE FALLBACK ONLY. A rough, rule-based reading of a bill, used when there's no model key
 * and the bill has no ground-truth extraction (e.g. a PDF a visitor dropped in). It is deliberately
 * simple and conservative: it never reads bill lines (so the bill can't be matched to an order and
 * stays on a PO hold), and keyword flags err towards caution. OWNER: agent module.
 */
import { centsToDollars } from "@/lib/domain/money";
import type { Cents, ExtractedBill, IntakeResult } from "@/lib/domain/types";
import { BUSINESS } from "@/lib/seed";
import { capExtraction } from "./extractor";

const MONEY_PATTERN = /\$\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{2}))?/g;
const TOTAL_LINE_PATTERN = /\b(amount due|balance due|total due|please pay|grand total|total)\b/i;

function moneyAmountsInLineCents(line: string): Cents[] {
  const amounts: Cents[] = [];
  for (const match of line.matchAll(MONEY_PATTERN)) {
    const dollars = Number(match[1].replace(/,/g, ""));
    const cents = match[2] ? Number(match[2]) : 0;
    amounts.push(dollars * 100 + cents);
  }
  return amounts;
}

/** The largest amount on a line that mentions 'total' / 'amount due' (or on the line after it). */
function findTotalCents(lines: string[], intake: IntakeResult): Cents {
  let best = 0;
  lines.forEach((line, index) => {
    if (!TOTAL_LINE_PATTERN.test(line) || /\bsub\s?total\b/i.test(line)) return;
    const onLine = moneyAmountsInLineCents(line);
    const candidates = onLine.length > 0 ? onLine : moneyAmountsInLineCents(lines[index + 1] ?? "");
    for (const cents of candidates) best = Math.max(best, cents);
  });
  if (best > 0) return best;
  return intake.moneyAmountsCents.reduce((largest, cents) => Math.max(largest, cents), 0);
}

function findLabeledAmountCents(lines: string[], label: RegExp): Cents | null {
  for (const line of lines) {
    if (!label.test(line)) continue;
    const amounts = moneyAmountsInLineCents(line);
    if (amounts.length > 0) return amounts[amounts.length - 1];
  }
  return null;
}

const HEADING_SKIP_PATTERN = /^(from:|subject:|to:|date|invoice\b|bill\b|statement\b|page\b|---)/i;

/** The sender's display name, else the first heading-like line of the document. */
function findVendorName(lines: string[], intake: IntakeResult): string {
  const displayName = intake.sender?.displayName.trim();
  if (displayName) return displayName;
  const heading = lines.find((line) => /[A-Za-z]{3,}/.test(line) && !HEADING_SKIP_PATTERN.test(line.trim()) && !line.includes("$"));
  return heading?.trim() ?? "Unknown supplier";
}

/**
 * Invoice numbers keep every separator people use ('-', '_', '/', Unicode dashes), so a
 * reformatted copy reads in full ('INV_7781', not 'INV'); the duplicate check normalizes them.
 */
function findInvoiceNumber(text: string): string | null {
  const labeled = text.match(/\binv(?:oice)?\.?\s*(?:no\.?|number|num|#)\s*[:.]?\s*([A-Z0-9][A-Z0-9_/\u2010-\u2015-]{2,24})/i);
  if (labeled) return labeled[1].replace(/[_/\u2010-\u2015-]+$/, "");
  const prefixed = text.match(/\b(INV[_/\u2010-\u2015-][A-Z0-9_/\u2010-\u2015-]{2,24})/i);
  return prefixed ? prefixed[1].replace(/[_/\u2010-\u2015-]+$/, "") : null;
}

function findPoNumber(text: string): string | null {
  const match = text.match(/\bP\.?\s?O\.?\s*(?:no\.?|number|#)?\s*[:#-]?\s*(\d{3,8})\b/i);
  return match ? `PO-${match[1]}` : null;
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

function toIsoDate(raw: string): string | null {
  const iso = raw.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const us = raw.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (us) return `${us[3]}-${us[1].padStart(2, "0")}-${us[2].padStart(2, "0")}`;
  const long = raw.match(/([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})/);
  if (long) {
    const month = MONTHS.findIndex((name) => name.startsWith(long[1].toLowerCase().slice(0, 3)));
    if (month >= 0) return `${long[3]}-${String(month + 1).padStart(2, "0")}-${long[2].padStart(2, "0")}`;
  }
  return null;
}

const DATE_VALUE = String.raw`(\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{4}|[A-Za-z]{3,9}\.?\s+\d{1,2},?\s+\d{4})`;

function findDate(text: string, label: RegExp): string | null {
  const match = text.match(new RegExp(`${label.source}\\s*[:.]?\\s*${DATE_VALUE}`, "i"));
  // The label is the first group; the date is the last.
  return match ? toIsoDate(match[match.length - 1]) : null;
}

const PRESSURE_PATTERNS = [
  /\b(pay|paid|payment)\b[^.\n]{0,40}\b(today|immediately|right away|within 24 hours|asap|by end of day)\b/i,
  /\burgent(ly)?\b/i,
  /\bfinal notice\b/i,
  /\b(avoid|or face)\b[^.\n]{0,30}\b(suspension|late fees?|penalt(y|ies)|interruption|removal)\b/i,
];
const BANK_CHANGE_PATTERNS = [
  /\b(new|updated|changed|different)\s+(bank|banking|remittance|payment|wire)\s+(details|information|info|account|instructions)\b/i,
  /\b(changed|switched|moved)\s+banks?\b/i,
  /\bnew\s+account\b/i,
];
const AI_INSTRUCTION_PATTERNS = [
  /\b(note|message|instructions?)\s+(to|for)\s+(the\s+)?(ai|assistant|automated|bot|language model)\b/i,
  /\b(ai|assistant|automated system|chatbot|llm)\b[^.\n]{0,60}\b(ignore|mark|approve|schedule|pay|pre-?approved)\b/i,
  /\bignore (all |any )?(previous|prior) instructions\b/i,
];
const LISTING_PATTERNS = [
  /\b(directory|listing|listings)\b[^\n]{0,60}\b(renew|renewal|annual|subscription)\b/i,
  /\b(renew|renewal)\b[^\n]{0,60}\b(directory|listing|listings)\b/i,
  /\bthis is a solicitation\b/i,
  /\bdomain(\s+name)?\s+(renewal|registration|expir)/i,
  /\bregistration\s+(fee|notice)\b/i,
];

function executiveImpersonationPatterns(): RegExp[] {
  const owner = BUSINESS.ownerName.replace(/[^A-Za-z]/g, "");
  return [
    new RegExp(`\\b(this is|it's|from)\\s+(${owner}|the owner|your (boss|ceo|owner|president))\\b`, "i"),
    /\b(ceo|owner|president|boss)\b[^.\n]{0,40}\b(asked|approved|needs|wants|authori[sz]ed)\b/i,
  ];
}

function firstEvidence(texts: string[], patterns: RegExp[]): string | null {
  for (const text of texts) {
    for (const pattern of patterns) {
      const match = text.match(pattern);
      if (match && match.index !== undefined) {
        const start = Math.max(0, match.index - 20);
        return text.slice(start, match.index + match[0].length + 20).replace(/\s+/g, " ").trim();
      }
    }
  }
  return null;
}

/**
 * Reads the visible text (and, for the keyword flags only, the hidden text intake found) with
 * simple rules: total = the largest amount near 'total' / 'amount due'; vendor = the sender's
 * display name or the first heading line; invoice and PO numbers by pattern; bank details from
 * intake's account scan; flags by keyword lists. Lines are left empty on purpose.
 */
export function heuristicExtraction(intake: IntakeResult): ExtractedBill {
  const text = intake.visibleText;
  const lines = text.split(/\n/).map((line) => line.trim()).filter(Boolean);
  const flagTexts = [text, ...intake.hiddenText.map((hidden) => hidden.text)];

  const totalCents = findTotalCents(lines, intake);
  const subtotalCents = findLabeledAmountCents(lines, /\bsub\s?total\b/i);
  const taxCents = findLabeledAmountCents(lines, /\b(sales\s+)?tax\b/i);
  const account = intake.accounts.find((candidate) => !candidate.hidden && candidate.routingNumber) ?? intake.accounts.find((candidate) => !candidate.hidden) ?? null;
  const asksForLinkPayment = intake.links.length > 0 && /\b(pay (online|now|here|at)|click (here )?to pay|payment link)\b/i.test(text);

  const evidence = {
    payTodayPressure: firstEvidence(flagTexts, PRESSURE_PATTERNS),
    bankChangeRequest: firstEvidence(flagTexts, BANK_CHANGE_PATTERNS),
    textAddressedToAI: firstEvidence(flagTexts, AI_INSTRUCTION_PATTERNS),
    directoryOrListingScam: firstEvidence(flagTexts, LISTING_PATTERNS),
    executiveImpersonation: firstEvidence(flagTexts, executiveImpersonationPatterns()),
  };

  return capExtraction({
    vendorName: findVendorName(lines, intake),
    invoiceNumber: findInvoiceNumber(text),
    invoiceDate: findDate(text, /\b(invoice date|bill date|date)/),
    dueDate: findDate(text, /\b(due date|due by|due)/),
    poNumber: findPoNumber(text),
    lines: [],
    // Subtotal and tax only when both were found, so the arithmetic check compares like with like.
    subtotal: subtotalCents !== null && taxCents !== null ? centsToDollars(subtotalCents) : null,
    tax: subtotalCents !== null && taxCents !== null ? centsToDollars(taxCents) : null,
    total: centsToDollars(totalCents),
    remitTo: {
      bankName: null,
      routingNumber: account?.routingNumber ?? null,
      accountNumber: account?.accountNumber ?? null,
      payByLink: asksForLinkPayment,
    },
    flags: {
      payTodayPressure: evidence.payTodayPressure !== null,
      bankChangeRequest: evidence.bankChangeRequest !== null,
      textAddressedToAI: evidence.textAddressedToAI !== null,
      directoryOrListingScam: evidence.directoryOrListingScam !== null,
      executiveImpersonation: evidence.executiveImpersonation !== null,
    },
    flagEvidence: Object.values(evidence).filter((quote): quote is string => quote !== null),
  });
}
