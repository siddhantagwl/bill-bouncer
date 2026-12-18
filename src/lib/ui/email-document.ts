/**
 * The HTML document served to the sandboxed email iframe. Pure. OWNER: UI module.
 *
 * Seeded and "Try to scam it" emails carry HTML rendered by our own escaped templates (never
 * visitor-authored HTML), so it is served as is: the iframe sandbox and the CSP stop it from
 * running scripts or loading anything. Plain-text emails are escaped here.
 */
import type { IncomingBill } from "@/lib/domain/types";

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const NOTICE_STYLE =
  "margin:0;padding:32px 24px;font-family:system-ui,-apple-system,Segoe UI,sans-serif;font-size:14px;line-height:1.5;color:#52606d;";

function noticeDocument(message: string): string {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body style="${NOTICE_STYLE}"><p style="margin:0;">${escapeHtml(message)}</p></body></html>`;
}

export function emailDocumentForBill(bill: IncomingBill | null): string {
  if (!bill) return noticeDocument("We couldn't find this bill. Bills you add are removed after an hour.");
  if (!bill.email) return noticeDocument("This bill arrived as a PDF on its own, without an email.");
  if (bill.email.html) return bill.email.html;
  if (bill.email.text) {
    return `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body style="${NOTICE_STYLE}color:#1f2933;"><pre style="margin:0;white-space:pre-wrap;font-family:inherit;">${escapeHtml(bill.email.text)}</pre></body></html>`;
  }
  return noticeDocument("This email has no message text.");
}
