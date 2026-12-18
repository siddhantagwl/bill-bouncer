/**
 * Collects URLs from bill text and markup. URLs are only recorded, never fetched or opened.
 */

const MAX_LINKS = 50;
const MAX_LINK_CHARS = 500;

/** http(s) URLs and bare "www." addresses written in text. */
const URL_IN_TEXT = /\b(?:https?:\/\/|www\.)[^\s<>"'`]+/gi;

/** Removes sentence punctuation glued to the end of a URL written in text ("...example/renew."). */
function trimUrlTrailingPunctuation(url: string): string {
  let trimmed = url.replace(/[.,;:!?'"]+$/, "");
  // Drop a closing bracket that has no opening partner inside the URL ("(see https://x.example)").
  while (/[)\]}]$/.test(trimmed)) {
    const closer = trimmed.slice(-1);
    const opener = closer === ")" ? "(" : closer === "]" ? "[" : "{";
    if (trimmed.split(opener).length >= trimmed.split(closer).length) break;
    trimmed = trimmed.slice(0, -1).replace(/[.,;:!?'"]+$/, "");
  }
  return trimmed;
}

export function findUrlsInText(text: string): string[] {
  const urls: string[] = [];
  for (const match of text.matchAll(URL_IN_TEXT)) {
    const url = trimUrlTrailingPunctuation(match[0].slice(0, MAX_LINK_CHARS));
    if (url.length > "www.".length) urls.push(url);
  }
  return urls;
}

/** True for an href/action we should record: web addresses only (not mailto:, tel:, javascript:, #anchors). */
export function isWebAddress(href: string): boolean {
  return /^(?:https?:\/\/|www\.)/i.test(href.trim());
}

/** Trims, caps and de-duplicates URLs, keeping the first-seen order. */
export function collectUniqueLinks(urls: string[]): string[] {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const raw of urls) {
    const url = raw.trim().slice(0, MAX_LINK_CHARS);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    unique.push(url);
    if (unique.length >= MAX_LINKS) break;
  }
  return unique;
}
