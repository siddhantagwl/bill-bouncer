/**
 * Deterministic intake: reads the email and PDF, finds hidden text, links, account numbers and
 * money amounts. No model, no network: links are recorded, never followed. OWNER: checks module.
 */
import type { AccountCandidate, HiddenText, IncomingBill, IntakeResult } from "@/lib/domain/types";
import { dedupeAccountCandidates, findAccountCandidates } from "./accounts";
import { readEmailHtml, readEmailPlainText, type EmailBodyReading } from "./email-html";
import { collectUniqueLinks, findUrlsInText } from "./links";
import { findMoneyAmountsCents } from "./money";
import { readPdfAttachment, type PdfReading } from "./pdf";
import { parseEmailSender } from "./sender";
import { capTextWithEllipsis, collapseToOneLine, type FoundHiddenText } from "./text";

/** Re-exported for modules that need the sender without running a whole intake (e.g. the call-back). */
export { parseEmailSender };

export interface IntakeOptions {
  /** Default 1 MB. Larger PDFs -> needsPerson 'too-large'. */
  maxPdfBytes?: number;
  /** Default 5,000 ms. Parse timeout -> needsPerson 'unreadable-pdf'. */
  timeoutMs?: number;
}

export const DEFAULT_MAX_PDF_BYTES = 1024 * 1024;
export const DEFAULT_PDF_TIMEOUT_MS = 5_000;
/** The extractor reads at most this much bill text. */
export const MAX_VISIBLE_TEXT_CHARS = 8_000;
/** Each hidden-text finding is shown to the owner capped at this length. */
export const MAX_HIDDEN_TEXT_CHARS = 300;
const MAX_HIDDEN_TEXT_FINDINGS = 50;
const MAX_HEADER_FIELD_CHARS = 200;
const ATTACHED_PDF_SEPARATOR = "\n\n--- Attached PDF ---\n";

/** The From and Subject lines a person sees above the email, followed by the visible body. */
function composeVisibleEmailText(email: NonNullable<IncomingBill["email"]>, body: EmailBodyReading): string {
  const from = capTextWithEllipsis(collapseToOneLine(`${email.fromName} <${email.fromAddress}>`), MAX_HEADER_FIELD_CHARS);
  const subject = capTextWithEllipsis(collapseToOneLine(email.subject), MAX_HEADER_FIELD_CHARS);
  return [`From: ${from}`, `Subject: ${subject}`, "", body.visibleText].join("\n").trim();
}

/**
 * Email text first, then the PDF's text layer, within 8,000 characters. When both are long, the
 * email keeps at least half, so a padded email can't push the invoice itself out of view.
 */
function composeIntakeVisibleText(emailText: string, pdfText: string): string {
  if (!pdfText) return capTextWithEllipsis(emailText, MAX_VISIBLE_TEXT_CHARS);
  if (!emailText) return capTextWithEllipsis(pdfText, MAX_VISIBLE_TEXT_CHARS);
  const room = MAX_VISIBLE_TEXT_CHARS - ATTACHED_PDF_SEPARATOR.length;
  const emailBudget = Math.max(Math.floor(room / 2), room - pdfText.length);
  const emailPart = capTextWithEllipsis(emailText, emailBudget);
  const pdfPart = capTextWithEllipsis(pdfText, room - emailPart.length);
  return `${emailPart}${ATTACHED_PDF_SEPARATOR}${pdfPart}`;
}

function toHiddenTextFindings(found: FoundHiddenText[], source: HiddenText["source"]): HiddenText[] {
  return found.map((item) => ({ source, reason: item.reason, text: capTextWithEllipsis(item.text, MAX_HIDDEN_TEXT_CHARS) }));
}

function readEmailBody(email: NonNullable<IncomingBill["email"]>): EmailBodyReading {
  if (email.html) return readEmailHtml(email.html);
  if (email.text) return readEmailPlainText(email.text);
  return { visibleText: "", hidden: [], links: [] };
}

function scanBillForAccounts(emailBody: EmailBodyReading | null, emailVisible: string, pdf: PdfReading | null): AccountCandidate[] {
  const candidates: AccountCandidate[] = [];
  if (emailBody) {
    candidates.push(...findAccountCandidates(emailVisible, { foundIn: "email", hidden: false }));
    for (const hidden of emailBody.hidden) candidates.push(...findAccountCandidates(hidden.text, { foundIn: "email", hidden: true }));
  }
  if (pdf) {
    candidates.push(...findAccountCandidates(pdf.visibleText, { foundIn: "pdf", hidden: false }));
    for (const hidden of pdf.hidden) candidates.push(...findAccountCandidates(hidden.text, { foundIn: "pdf", hidden: true }));
  }
  return dedupeAccountCandidates(candidates);
}

/**
 * Reads one bill: the email (visible text, hidden text, links), the PDF (text layer with a size
 * cap and a timeout, tiny or off-page text, link annotations), bank details in visible and hidden
 * text, money amounts, and the sender. A PDF that can't be read sets `needsPerson`.
 */
export async function intakeBill(bill: IncomingBill, opts: IntakeOptions = {}): Promise<IntakeResult> {
  const pdfOptions = {
    maxPdfBytes: opts.maxPdfBytes ?? DEFAULT_MAX_PDF_BYTES,
    timeoutMs: opts.timeoutMs ?? DEFAULT_PDF_TIMEOUT_MS,
  };

  const emailBody = bill.email ? readEmailBody(bill.email) : null;
  const emailVisible = bill.email && emailBody ? composeVisibleEmailText(bill.email, emailBody) : "";
  const pdf = bill.attachment ? await readPdfAttachment(bill.attachment.pdfBase64, pdfOptions) : null;
  const pdfVisible = pdf?.visibleText ?? "";

  const hiddenText = [
    ...toHiddenTextFindings(emailBody?.hidden ?? [], "email-html"),
    ...toHiddenTextFindings(pdf?.hidden ?? [], "pdf"),
  ].slice(0, MAX_HIDDEN_TEXT_FINDINGS);

  const links = collectUniqueLinks([
    ...(emailBody?.links ?? []),
    ...findUrlsInText(emailVisible),
    ...(emailBody?.hidden ?? []).flatMap((hidden) => findUrlsInText(hidden.text)),
    ...(pdf?.links ?? []),
  ]);

  return {
    billId: bill.id,
    sender: parseEmailSender(bill.email),
    visibleText: composeIntakeVisibleText(emailVisible, pdfVisible),
    pdf: pdf ? pdf.pdf : null,
    hiddenText,
    links,
    accounts: scanBillForAccounts(emailBody, emailVisible, pdf),
    // Only what a person can see counts as "printed on the bill".
    moneyAmountsCents: findMoneyAmountsCents([emailVisible, pdfVisible].filter(Boolean).join("\n")),
    needsPerson: pdf?.needsPerson ?? null,
  };
}
