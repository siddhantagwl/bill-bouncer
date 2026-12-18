/**
 * Small text helpers shared by the intake readers (email HTML, PDF, plain text).
 */
import type { HiddenTextReason } from "@/lib/domain/types";

/** Hidden text as found, before the 300-char cap (so bank details inside it can still be scanned). */
export interface FoundHiddenText {
  reason: HiddenTextReason;
  text: string;
}

/**
 * Invisible characters that hide or split text: zero-width space / non-joiner / joiner
 * (U+200B-U+200D), word joiner (U+2060), zero-width no-break space / BOM (U+FEFF), plus the
 * Unicode "tag" characters (U+E0000-U+E007F), which are invisible but readable by AI models.
 */
const INVISIBLE_CHARS = /[\u200B-\u200D\u2060\uFEFF\u{E0000}-\u{E007F}]/gu;

export function countInvisibleChars(text: string): number {
  return text.match(INVISIBLE_CHARS)?.length ?? 0;
}

export function stripInvisibleChars(text: string): string {
  return text.replace(INVISIBLE_CHARS, "");
}

/** A byte-order mark at the very start of a body is an encoding artifact, not hidden text. */
export function stripLeadingByteOrderMark(text: string): string {
  return text.startsWith("\uFEFF") ? text.slice(1) : text;
}

/**
 * Collapses runs of spaces and tabs (including non-breaking spaces), trims every line and keeps
 * at most one blank line in a row. Line structure survives.
 */
export function normalizeTextLayout(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Collapses all whitespace (newlines included) into single spaces. For short, one-line snippets. */
export function collapseToOneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Cuts text to at most `maxChars` characters, ending with an ellipsis when it was cut. */
export function capTextWithEllipsis(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(0, maxChars - 1)).trimEnd()}\u2026`;
}

/** What to show for invisible characters that carry no readable text at all. */
export function describeInvisibleOnlyText(count: number): string {
  return `[${count} invisible characters]`;
}

/** One 'zero-width-chars' finding per line of plain text that contains invisible characters. */
export function findZeroWidthTextByLine(text: string): FoundHiddenText[] {
  const found: FoundHiddenText[] = [];
  for (const line of text.split(/\r?\n/)) {
    const count = countInvisibleChars(line);
    if (count === 0) continue;
    const readable = collapseToOneLine(stripInvisibleChars(line));
    found.push({ reason: "zero-width-chars", text: readable || describeInvisibleOnlyText(count) });
  }
  return found;
}
