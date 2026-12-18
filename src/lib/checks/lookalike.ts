/**
 * Lookalike-domain detection: is a sender's domain made to look like a supplier's real one?
 * Pure string work over domains; nothing is resolved or fetched.
 */

export type LookalikeTechnique =
  | "other-alphabet"
  | "swapped-letters"
  | "hyphen"
  | "other-ending"
  | "typo"
  | "name-as-subdomain"
  | "extra-letters";

export interface LookalikeMatch {
  technique: LookalikeTechnique;
  /** Edit distance between the (normalized) names; smaller is a closer imitation. */
  distance: number;
  /** For swapped letters: what stands in for what, e.g. { fake: 'rn', real: 'm' }. */
  swap?: { fake: string; real: string };
  /** For a one-letter typo: the difference in words, e.g. 'has "n" where theirs has "m"'. */
  oneLetterDifference?: string;
}

/** ASCII look-alikes: what a scammer writes -> the letter it imitates. */
export const ASCII_CONFUSABLE_PAIRS: readonly { fake: string; real: string }[] = [
  { fake: "rn", real: "m" },
  { fake: "vv", real: "w" },
  { fake: "cl", real: "d" },
  { fake: "0", real: "o" },
  { fake: "1", real: "l" },
  // An uppercase I looks like a lowercase l; domains are case-insensitive, so it arrives as "i".
  { fake: "i", real: "l" },
];

/** Labels that are endings (TLD-like), not a company's name: "co" in harbormech.co.example. */
const GENERIC_DOMAIN_LABELS = new Set(["com", "net", "org", "co", "biz", "info", "io", "us", "uk", "ca", "example", "test"]);

/** Names shorter than this are compared exactly only (too short for fuzzy matching). */
const MIN_FUZZY_NAME_LENGTH = 4;
/** A supplier name this long, followed or preceded by extra letters, still counts as imitated. */
const MIN_EMBEDDED_NAME_LENGTH = 6;

/** Rewrites ASCII look-alikes to the letters they imitate (rn->m, vv->w, cl->d, 0->o, 1->l, i->l). */
export function normalizeAsciiConfusables(name: string): string {
  let normalized = name.toLowerCase();
  for (const { fake, real } of ASCII_CONFUSABLE_PAIRS) normalized = normalized.split(fake).join(real);
  return normalized;
}

/**
 * Optimal-string-alignment Damerau-Levenshtein distance: insertions, deletions, substitutions and
 * swaps of two neighbouring letters each cost 1.
 */
export function damerauLevenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  const rows = a.length + 1;
  const cols = b.length + 1;
  const d: number[][] = Array.from({ length: rows }, (_, i) => Array.from({ length: cols }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i < rows; i++) {
    for (let j = 1; j < cols; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[a.length][b.length];
}

// ---------------------------------------------------------------------------
// Punycode (RFC 3492) decoding, for 'xn--' labels
// ---------------------------------------------------------------------------

const PUNY_BASE = 36;
const PUNY_TMIN = 1;
const PUNY_TMAX = 26;
const PUNY_SKEW = 38;
const PUNY_DAMP = 700;
const PUNY_INITIAL_BIAS = 72;
const PUNY_INITIAL_N = 128;
const PUNY_MAX_INT = 0x7fffffff;

function punycodeDigitValue(codePoint: number): number {
  if (codePoint >= 0x30 && codePoint <= 0x39) return codePoint - 22; // 0-9 -> 26-35
  if (codePoint >= 0x41 && codePoint <= 0x5a) return codePoint - 0x41; // A-Z -> 0-25
  if (codePoint >= 0x61 && codePoint <= 0x7a) return codePoint - 0x61; // a-z -> 0-25
  return PUNY_BASE;
}

function adaptPunycodeBias(delta: number, numPoints: number, firstTime: boolean): number {
  let scaled = firstTime ? Math.floor(delta / PUNY_DAMP) : Math.floor(delta / 2);
  scaled += Math.floor(scaled / numPoints);
  let k = 0;
  while (scaled > ((PUNY_BASE - PUNY_TMIN) * PUNY_TMAX) / 2) {
    scaled = Math.floor(scaled / (PUNY_BASE - PUNY_TMIN));
    k += PUNY_BASE;
  }
  return k + Math.floor(((PUNY_BASE - PUNY_TMIN + 1) * scaled) / (scaled + PUNY_SKEW));
}

/** Decodes the part after 'xn--' of a punycode label. Null when it isn't valid punycode. */
export function decodePunycode(encoded: string): string | null {
  const output: number[] = [];
  const lastDelimiter = encoded.lastIndexOf("-");
  const basicLength = Math.max(0, lastDelimiter);
  for (let j = 0; j < basicLength; j++) {
    const codePoint = encoded.charCodeAt(j);
    if (codePoint >= 0x80) return null;
    output.push(codePoint);
  }
  let n = PUNY_INITIAL_N;
  let bias = PUNY_INITIAL_BIAS;
  let i = 0;
  for (let index = lastDelimiter > 0 ? lastDelimiter + 1 : 0; index < encoded.length; ) {
    const previousI = i;
    for (let w = 1, k = PUNY_BASE; ; k += PUNY_BASE) {
      if (index >= encoded.length) return null;
      const digit = punycodeDigitValue(encoded.charCodeAt(index++));
      if (digit >= PUNY_BASE || digit > Math.floor((PUNY_MAX_INT - i) / w)) return null;
      i += digit * w;
      const t = k <= bias ? PUNY_TMIN : k >= bias + PUNY_TMAX ? PUNY_TMAX : k - bias;
      if (digit < t) break;
      if (w > Math.floor(PUNY_MAX_INT / (PUNY_BASE - t))) return null;
      w *= PUNY_BASE - t;
    }
    const length = output.length + 1;
    bias = adaptPunycodeBias(i - previousI, length, previousI === 0);
    if (Math.floor(i / length) > PUNY_MAX_INT - n) return null;
    n += Math.floor(i / length);
    i %= length;
    if (n > 0x10ffff) return null;
    output.splice(i, 0, n);
    i++;
  }
  return String.fromCodePoint(...output);
}

// ---------------------------------------------------------------------------
// Other alphabets
// ---------------------------------------------------------------------------

/** Cyrillic and Greek letters that look like Latin ones. */
const HOMOGLYPHS: Record<string, string> = {
  "\u0430": "a", // Cyrillic a
  "\u0435": "e", // Cyrillic ie
  "\u043E": "o", // Cyrillic o
  "\u0440": "p", // Cyrillic er
  "\u0441": "c", // Cyrillic es
  "\u0443": "y", // Cyrillic u
  "\u0445": "x", // Cyrillic ha
  "\u0456": "i", // Cyrillic dotted i
  "\u0458": "j", // Cyrillic je
  "\u0455": "s", // Cyrillic dze
  "\u0501": "d", // Cyrillic komi de
  "\u04BB": "h", // Cyrillic shha
  "\u04CF": "l", // Cyrillic palochka
  "\u051B": "q", // Cyrillic qa
  "\u051D": "w", // Cyrillic we
  "\u043A": "k", // Cyrillic ka
  "\u043C": "m", // Cyrillic em
  "\u0442": "t", // Cyrillic te
  "\u0432": "b", // Cyrillic ve
  "\u043D": "h", // Cyrillic en
  "\u0433": "r", // Cyrillic ghe
  "\u03BF": "o", // Greek omicron
  "\u03B1": "a", // Greek alpha
  "\u03B5": "e", // Greek epsilon
  "\u03B9": "i", // Greek iota
  "\u03BA": "k", // Greek kappa
  "\u03BD": "v", // Greek nu
  "\u03C1": "p", // Greek rho
  "\u03C4": "t", // Greek tau
  "\u03C5": "u", // Greek upsilon
  "\u03C7": "x", // Greek chi
  "\u0261": "g", // Latin script g
  "\u0131": "i", // Latin dotless i
};

/** True when a domain uses non-ASCII letters or punycode ('xn--') labels. */
export function usesNonAsciiOrPunycode(domain: string): boolean {
  return /[^\x00-\x7f]/.test(domain) || domain.split(".").some((label) => label.startsWith("xn--"));
}

/** A label written in Latin look-alikes: decodes punycode, strips accents, maps homoglyphs. */
export function toLatinSkeleton(label: string): string {
  const decoded = label.startsWith("xn--") ? (decodePunycode(label.slice(4)) ?? label) : label;
  return [...decoded.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()].map((ch) => HOMOGLYPHS[ch] ?? ch).join("");
}

// ---------------------------------------------------------------------------
// Comparing a sender's domain with a supplier's
// ---------------------------------------------------------------------------

export interface DomainParts {
  labels: string[];
  /** The company-name label: 'harbormech' in mail.harbormech.example and harbormech.co.example. */
  name: string;
  /** Everything after the name: 'example', 'co.example'. */
  ending: string;
  /** Labels in front of the name: ['mail'] in mail.harbormech.example. */
  prefixLabels: string[];
}

export function splitDomainName(domain: string): DomainParts {
  const labels = domain.toLowerCase().split(".").filter(Boolean);
  if (labels.length <= 1) return { labels, name: labels[0] ?? "", ending: "", prefixLabels: [] };
  let nameIndex = labels.length - 2;
  while (nameIndex > 0 && GENERIC_DOMAIN_LABELS.has(labels[nameIndex])) nameIndex--;
  return {
    labels,
    name: labels[nameIndex],
    ending: labels.slice(nameIndex + 1).join("."),
    prefixLabels: labels.slice(0, nameIndex),
  };
}

/** True when `domain` is `ownDomain` or one of its subdomains (billing.harbormech.example). */
export function isSameOrSubdomain(domain: string, ownDomain: string): boolean {
  const d = domain.toLowerCase();
  const own = ownDomain.toLowerCase();
  return d === own || d.endsWith(`.${own}`);
}

function maxTypoDistance(nameLength: number): number {
  if (nameLength >= 6) return 2;
  if (nameLength >= MIN_FUZZY_NAME_LENGTH) return 1;
  return 0;
}

/**
 * Describes a single edit between a lookalike name and the real one, in words:
 * 'has "n" where theirs has "m"', 'has an extra "h"', 'leaves out the "r"', 'swaps "ch" to "hc"'.
 */
export function describeOneLetterDifference(fake: string, real: string): string | null {
  if (fake.length === real.length) {
    const differing = [...fake].flatMap((ch, i) => (ch === real[i] ? [] : [i]));
    if (differing.length === 1) {
      const i = differing[0];
      return `has "${fake[i]}" where theirs has "${real[i]}"`;
    }
    const [i, j] = differing;
    if (differing.length === 2 && j === i + 1 && fake[i] === real[j] && fake[j] === real[i]) {
      return `swaps "${real.slice(i, i + 2)}" to "${fake.slice(i, i + 2)}"`;
    }
    return null;
  }
  if (fake.length === real.length + 1) {
    for (let i = 0; i < fake.length; i++) {
      if (fake.slice(0, i) + fake.slice(i + 1) === real) return `has an extra "${fake[i]}"`;
    }
  }
  if (fake.length + 1 === real.length) {
    for (let i = 0; i < real.length; i++) {
      if (real.slice(0, i) + real.slice(i + 1) === fake) return `leaves out the "${real[i]}"`;
    }
  }
  return null;
}

function findSwappedPair(senderName: string, vendorName: string): { fake: string; real: string } | undefined {
  for (const pair of ASCII_CONFUSABLE_PAIRS) {
    if (senderName.includes(pair.fake) && senderName.split(pair.fake).join(pair.real) === vendorName) return pair;
    if (vendorName.includes(pair.fake) && vendorName.split(pair.fake).join(pair.real) === senderName) {
      return { fake: pair.real, real: pair.fake };
    }
  }
  return undefined;
}

/**
 * How `senderDomain` imitates `vendorDomain`, or null when it doesn't. The same domain (or one of
 * its subdomains) is not a lookalike, and neither is a clearly unrelated domain.
 */
export function findLookalikeTechnique(senderDomain: string, vendorDomain: string): LookalikeMatch | null {
  const senderLower = senderDomain.toLowerCase();
  const vendorLower = vendorDomain.toLowerCase();
  if (isSameOrSubdomain(senderLower, vendorLower)) return null;

  const sender = splitDomainName(senderLower);
  const vendor = splitDomainName(vendorLower);
  if (!sender.name || !vendor.name) return null;

  // Letters from another alphabet (a Cyrillic 'a' for the Latin one), raw or punycode-encoded.
  if (usesNonAsciiOrPunycode(senderLower)) {
    const skeleton = normalizeAsciiConfusables(toLatinSkeleton(sender.name));
    const distance = damerauLevenshteinDistance(skeleton, normalizeAsciiConfusables(vendor.name));
    if (distance <= Math.min(1, maxTypoDistance(vendor.name.length))) return { technique: "other-alphabet", distance };
  }

  const s = sender.name;
  const v = vendor.name;
  const sameName = s === v;
  const sameAfterSwaps = normalizeAsciiConfusables(s) === normalizeAsciiConfusables(v);
  const sameWithoutHyphens = s.replace(/-/g, "") === v.replace(/-/g, "");

  if (sameName) {
    // harbormech.net or harbormech.co.example imitate harbormech.example; the same name with the
    // same ending is the supplier's own domain.
    return sender.ending !== vendor.ending ? { technique: "other-ending", distance: 0 } : null;
  }
  if (sameAfterSwaps) return { technique: "swapped-letters", distance: 1, swap: findSwappedPair(s, v) };
  if (sameWithoutHyphens) return { technique: "hyphen", distance: 1 };

  const distance = Math.min(
    damerauLevenshteinDistance(s, v),
    damerauLevenshteinDistance(normalizeAsciiConfusables(s.replace(/-/g, "")), normalizeAsciiConfusables(v.replace(/-/g, ""))),
  );
  if (v.length >= MIN_FUZZY_NAME_LENGTH && distance <= maxTypoDistance(v.length)) {
    return { technique: "typo", distance, oneLetterDifference: describeOneLetterDifference(s, v) ?? undefined };
  }

  if (v.length >= MIN_EMBEDDED_NAME_LENGTH) {
    // The supplier's name in front of someone else's address: harbormech.billing-portal.example.
    if (sender.prefixLabels.some((label) => normalizeAsciiConfusables(label) === normalizeAsciiConfusables(v))) {
      return { technique: "name-as-subdomain", distance: 3 };
    }
    // The supplier's name plus extra letters or words: harbormech-billing.example.
    if (normalizeAsciiConfusables(s.replace(/-/g, "")).includes(normalizeAsciiConfusables(v.replace(/-/g, "")))) {
      return { technique: "extra-letters", distance: 3 };
    }
  }
  return null;
}
