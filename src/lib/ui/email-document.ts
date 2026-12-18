/**
 * The HTML document served to the sandboxed email iframe. Pure. OWNER: UI module.
 *
 * Seeded and "Try to scam it" emails carry HTML rendered by our own escaped templates (never
 * visitor-authored HTML), so it is served as is: the iframe sandbox and the CSP stop it from
 * running scripts or loading anything. Plain-text emails are escaped here.
 *
 * Every document gets a small responsive stylesheet (an inline <style>, which the CSP's
 * `style-src 'unsafe-inline'` already allows), so fixed-width email layouts fit the narrow pane.
 * It only constrains widths and wraps long words: it never sets display, visibility, opacity,
 * color, font size or position, so text hidden from people (white 1px text, display:none,
 * off-screen blocks) stays hidden here and is shown, as plain text, in "Text hidden from you".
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

/** Fits a fixed-width email into the pane: nothing wider than the frame, long words wrap. */
export const RESPONSIVE_EMAIL_STYLESHEET = [
  "html,body{max-width:100%;overflow-x:hidden}",
  "*,*::before,*::after{max-width:100%;box-sizing:border-box}",
  "table{width:100%!important}",
  "img{height:auto}",
  "body{overflow-wrap:anywhere}",
].join("");

const RESPONSIVE_STYLE_TAG = `<style>${RESPONSIVE_EMAIL_STYLESHEET}</style>`;

/**
 * Puts the responsive stylesheet first in the document's <head> (adding a <head> when there is
 * none), so the email's own inline styles still win wherever they say something.
 */
export function addResponsiveEmailStyles(html: string): string {
  const headTag = /<head(?:\s[^>]*)?>/i.exec(html);
  if (headTag) {
    const at = headTag.index + headTag[0].length;
    return `${html.slice(0, at)}${RESPONSIVE_STYLE_TAG}${html.slice(at)}`;
  }
  const htmlTag = /<html(?:\s[^>]*)?>/i.exec(html);
  if (htmlTag) {
    const at = htmlTag.index + htmlTag[0].length;
    return `${html.slice(0, at)}<head>${RESPONSIVE_STYLE_TAG}</head>${html.slice(at)}`;
  }
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html);
  const at = doctype ? doctype[0].length : 0;
  return `${html.slice(0, at)}${RESPONSIVE_STYLE_TAG}${html.slice(at)}`;
}

const NOTICE_STYLE =
  "margin:0;padding:32px 24px;font-family:system-ui,-apple-system,Segoe UI,sans-serif;font-size:14px;line-height:1.5;color:#52606d;";

function noticeDocument(message: string): string {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body style="${NOTICE_STYLE}"><p style="margin:0;">${escapeHtml(message)}</p></body></html>`;
}

function emailDocumentWithoutStyles(bill: IncomingBill | null): string {
  if (!bill) return noticeDocument("We couldn't find this bill. Bills you add are removed after an hour.");
  if (!bill.email) return noticeDocument("This bill arrived as a PDF on its own, without an email.");
  if (bill.email.html) return bill.email.html;
  if (bill.email.text) {
    return `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body style="${NOTICE_STYLE}color:#1f2933;"><pre style="margin:0;white-space:pre-wrap;font-family:inherit;">${escapeHtml(bill.email.text)}</pre></body></html>`;
  }
  return noticeDocument("This email has no message text.");
}

export function emailDocumentForBill(bill: IncomingBill | null): string {
  return addResponsiveEmailStyles(emailDocumentWithoutStyles(bill));
}
