/**
 * Finds bank details written on a bill: US routing numbers (9 digits, ABA checksum) and account
 * numbers (6-17 digits) near words like "routing", "account", "ACH" or "remit". Routing and
 * account numbers found close together are paired and fingerprinted.
 */
import { fingerprintAccount, isValidAbaRouting, last4 } from "@/lib/domain/fingerprint";
import type { AccountCandidate } from "@/lib/domain/types";

type CueKind = "routing" | "account" | "bank";

interface Cue {
  kind: CueKind;
  /** Strong bank words (bank, wire, ACH...) vs "remit", which usually introduces a postal address. */
  strong: boolean;
  start: number;
  end: number;
}

interface NumberToken {
  digits: string;
  /** The number as written, e.g. '4400 1234 9921'. */
  written: string;
  start: number;
  end: number;
}

interface ClassifiedToken extends NumberToken {
  role: "routing" | "account";
  cue: Cue;
}

/** How far before a number its cue word may be ("Account number on file with us: 12345678"). */
const CUE_LOOKBEHIND_CHARS = 80;
/** How far after a number its cue word may be ("123456789 (routing)"). */
const CUE_LOOKAHEAD_CHARS = 25;
/** A cue after the number counts as further away than one before it. */
const FOLLOWING_CUE_PENALTY = 40;
/** A routing number and an account number this close together are one set of bank details. */
const PAIRING_WINDOW_CHARS = 200;
/** A lone account number needs a bank word (bank, wire, ACH, remit, routing...) this close. */
const BANK_CONTEXT_BEFORE_CHARS = 120;
const BANK_CONTEXT_AFTER_CHARS = 60;

const MIN_ACCOUNT_DIGITS = 6;
const MAX_ACCOUNT_DIGITS = 17;
/** Bills are short; text past this point is not scanned (keeps the cost bounded). */
const MAX_SCANNED_CHARS = 50_000;

const CUE_WORDS = /\b(routing|aba|rtn|account|acct|a\/c|remit(?:tance)?|wire|ach|bank(?:ing)?|iban|swift)\b/gi;

function bankCueForWord(word: string, start: number, end: number): Cue {
  if (word === "routing" || word === "aba" || word === "rtn") return { kind: "routing", strong: true, start, end };
  if (word === "account" || word === "acct" || word === "a/c") return { kind: "account", strong: true, start, end };
  return { kind: "bank", strong: !word.startsWith("remit"), start, end };
}

function findBankCueWords(text: string): Cue[] {
  const cues: Cue[] = [];
  for (const match of text.matchAll(CUE_WORDS)) {
    const start = match.index ?? 0;
    const cue = bankCueForWord(match[1].toLowerCase(), start, start + match[0].length);
    // "Customer account 100234" is our account number with the supplier, not bank details.
    const before = text.slice(Math.max(0, start - 16), start);
    if (cue.kind === "account" && /\b(?:customer|client|member|loyalty)[\s#:-]*$/i.test(before)) continue;
    cues.push(cue);
  }
  return cues;
}

/** Digit runs, allowing single spaces or hyphens between groups ("4400 1234 9921", "021-000-021"). */
const DIGIT_GROUP_RUN = /\d+(?:[ -]\d+)*/g;

function splitIntoNumberTokens(text: string): NumberToken[] {
  const tokens: NumberToken[] = [];
  for (const match of text.matchAll(DIGIT_GROUP_RUN)) {
    const runStart = match.index ?? 0;
    const groups: NumberToken[] = [];
    for (const group of match[0].matchAll(/\d+/g)) {
      const start = runStart + (group.index ?? 0);
      groups.push({ digits: group[0], written: group[0], start, end: start + group[0].length });
    }
    // Groups of 2-6 digits read as one grouped number; anything else is separate numbers
    // ("123456789 000123449921" is a routing number followed by an account number).
    const readsAsOneNumber = groups.length > 1 && groups.every((g) => g.digits.length >= 2 && g.digits.length <= 6);
    if (readsAsOneNumber) {
      tokens.push({
        digits: groups.map((g) => g.digits).join(""),
        written: match[0],
        start: runStart,
        end: runStart + match[0].length,
      });
    } else {
      tokens.push(...groups);
    }
  }
  return tokens;
}

/** Phone numbers, dates, ZIP codes, PO boxes, money and codes glued to letters are never bank numbers. */
function numberLooksLikeNonBankValue(text: string, token: NumberToken): boolean {
  const before = text.slice(Math.max(0, token.start - 24), token.start);
  const after = text.slice(token.end, token.end + 2);
  const written = token.written;
  if (/[A-Za-z]$/.test(before) || /^[A-Za-z]/.test(after)) return true;
  if (/\$\s?$/.test(before) || /^[.,]\d/.test(after)) return true;
  if (/^\d{3}[ -]\d{4}$/.test(written) || /^\d{3}[ -]\d{3}[ -]\d{4}$/.test(written) || /\(\d{3}\)\s?$/.test(before)) return true;
  if (/^\d{4}-\d{2}-\d{2}$/.test(written) || /^\d{2}-\d{2}-\d{4}$/.test(written)) return true;
  if (/^\d{5}-\d{4}$/.test(written)) return true;
  if (/\b(?:phone|tel|call|fax|mobile|cell)\b\D{0,12}$/i.test(before)) return true;
  if (/\b(?:p\.?\s?o\.?\s?box|box|suite|ste|unit|apt)\.?\s?#?\s?$/i.test(before)) return true;
  return false;
}

function nearestBankCue(token: NumberToken, cues: Cue[]): Cue | null {
  let best: Cue | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const cue of cues) {
    let distance: number;
    if (cue.end <= token.start) {
      distance = token.start - cue.end;
      if (distance > CUE_LOOKBEHIND_CHARS) continue;
    } else if (cue.start >= token.end) {
      const gap = cue.start - token.end;
      if (gap > CUE_LOOKAHEAD_CHARS) continue;
      distance = gap + FOLLOWING_CUE_PENALTY;
    } else {
      continue;
    }
    if (distance < bestDistance) {
      best = cue;
      bestDistance = distance;
    }
  }
  return best;
}

function classifyNumberTokens(text: string, tokens: NumberToken[], cues: Cue[]): ClassifiedToken[] {
  const classified: ClassifiedToken[] = [];
  for (const token of tokens) {
    const length = token.digits.length;
    if (length < MIN_ACCOUNT_DIGITS || length > MAX_ACCOUNT_DIGITS) continue;
    if (numberLooksLikeNonBankValue(text, token)) continue;
    const cue = nearestBankCue(token, cues);
    if (!cue) continue;
    const isNineDigits = length === 9;
    if (cue.kind === "routing") {
      // "Routing: 12345678" with the wrong number of digits is not an account number either.
      if (isNineDigits) classified.push({ ...token, role: "routing", cue });
    } else if (isNineDigits && cue.kind === "bank" && isValidAbaRouting(token.digits)) {
      classified.push({ ...token, role: "routing", cue });
    } else {
      classified.push({ ...token, role: "account", cue });
    }
  }
  fixUpCombinedRoutingAccountLabels(classified, cues);
  return classified;
}

/**
 * "Routing / Account: 123456789 / 000123449921": both numbers sit closest to the word "Account".
 * When a valid 9-digit number is directly followed by another account number and a routing word
 * comes shortly before it, the first number is the routing number.
 */
function fixUpCombinedRoutingAccountLabels(tokens: ClassifiedToken[], cues: Cue[]): void {
  for (let i = 0; i < tokens.length - 1; i++) {
    const first = tokens[i];
    const second = tokens[i + 1];
    if (first.role !== "account" || second.role !== "account") continue;
    if (first.digits.length !== 9 || !isValidAbaRouting(first.digits)) continue;
    if (second.start - first.end > 60) continue;
    const routingWordBefore = cues.some(
      (cue) => cue.kind === "routing" && cue.end <= first.start && first.start - cue.end <= CUE_LOOKBEHIND_CHARS,
    );
    if (routingWordBefore) first.role = "routing";
  }
}

/**
 * Whether a lone account number (no routing number nearby) reads as bank details:
 * "ACH account 12345678", "Bank account: 12345678", "our new account 4400 1234 9921".
 * "Remit to: PO Box 123456" alone does not count; "remit" often introduces a postal address.
 */
function loneAccountReadsAsBankDetails(text: string, token: ClassifiedToken, cues: Cue[]): boolean {
  if (token.cue.kind === "bank") return token.cue.strong;
  const windowStart = token.start - BANK_CONTEXT_BEFORE_CHARS;
  const windowEnd = token.end + BANK_CONTEXT_AFTER_CHARS;
  const bankWordNearby = cues.some((cue) => cue.kind !== "account" && cue.start >= windowStart && cue.end <= windowEnd);
  if (bankWordNearby) return true;
  return /\bnew\s+(?:bank\s+)?account\b/i.test(text.slice(Math.max(0, token.start - CUE_LOOKBEHIND_CHARS), token.start));
}

function closestRoutingToken(account: ClassifiedToken, routings: ClassifiedToken[]): ClassifiedToken | null {
  let best: ClassifiedToken | null = null;
  let bestGap = Number.POSITIVE_INFINITY;
  for (const routing of routings) {
    const gap = routing.end <= account.start ? account.start - routing.end : routing.start - account.end;
    if (gap >= 0 && gap <= PAIRING_WINDOW_CHARS && gap < bestGap) {
      best = routing;
      bestGap = gap;
    }
  }
  return best;
}

/**
 * Bank details in one piece of text. An account number counts when it is paired with a routing
 * number, or when bank words are nearby; a lone "Account: 100234" is usually our customer number
 * with the supplier, so it is left out.
 */
export function findAccountCandidates(
  fullText: string,
  source: { foundIn: AccountCandidate["foundIn"]; hidden: boolean },
): AccountCandidate[] {
  const text = fullText.slice(0, MAX_SCANNED_CHARS);
  const cues = findBankCueWords(text);
  if (cues.length === 0) return [];
  const tokens = classifyNumberTokens(text, splitIntoNumberTokens(text), cues);
  const routings = tokens.filter((t) => t.role === "routing");
  const accounts = tokens.filter((t) => t.role === "account");

  const candidates: AccountCandidate[] = [];
  for (const account of accounts) {
    const routing = closestRoutingToken(account, routings);
    if (!routing && !loneAccountReadsAsBankDetails(text, account, cues)) continue;
    candidates.push({
      routingNumber: routing?.digits ?? null,
      accountNumber: account.digits,
      abaValid: routing ? isValidAbaRouting(routing.digits) : null,
      fingerprint: routing ? fingerprintAccount(routing.digits, account.digits) : null,
      last4: last4(account.digits),
      foundIn: source.foundIn,
      hidden: source.hidden,
    });
  }
  return candidates;
}

/** Drops repeats: the same routing + account once per place, and a lone account number that also appears paired. */
export function dedupeAccountCandidates(candidates: AccountCandidate[]): AccountCandidate[] {
  const placeOf = (c: AccountCandidate) => `${c.foundIn}:${c.hidden ? "hidden" : "visible"}`;
  const pairedAccounts = new Set(candidates.filter((c) => c.routingNumber).map((c) => `${placeOf(c)}:${c.accountNumber}`));
  const seen = new Set<string>();
  const unique: AccountCandidate[] = [];
  for (const candidate of candidates) {
    const place = placeOf(candidate);
    if (!candidate.routingNumber && pairedAccounts.has(`${place}:${candidate.accountNumber}`)) continue;
    const key = `${place}:${candidate.routingNumber ?? ""}:${candidate.accountNumber}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(candidate);
  }
  return unique;
}
