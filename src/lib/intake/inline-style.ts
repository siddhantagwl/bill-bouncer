/**
 * Small, forgiving parsers for the inline CSS of email HTML: just what hidden-text detection
 * needs (declarations, colors, lengths, font sizes). Nothing here executes or fetches anything.
 */

export type StyleDeclarations = Map<string, string>;

export interface RgbaColor {
  r: number;
  g: number;
  b: number;
  /** 0 (transparent) to 1 (opaqueColor). */
  a: number;
}

/** A color we can't evaluate: an unrecognized color name or a background image. Treated as not light. */
export const UNKNOWN_COLOR = "unknown" as const;
export type ParsedColor = RgbaColor | typeof UNKNOWN_COLOR;

/** Default text size of an email body. */
export const DEFAULT_FONT_SIZE_PX = 16;

/** Last declaration wins; property names and values lowercased; `!important` dropped. */
export function parseInlineStyleDeclarations(style: string | undefined): StyleDeclarations {
  const declarations: StyleDeclarations = new Map();
  if (!style) return declarations;
  const withoutComments = style.replace(/\/\*[\s\S]*?\*\//g, " ");
  for (const part of withoutComments.split(";")) {
    const colon = part.indexOf(":");
    if (colon <= 0) continue;
    const property = part.slice(0, colon).trim().toLowerCase();
    const value = part
      .slice(colon + 1)
      .replace(/!\s*important\s*$/i, "")
      .trim()
      .toLowerCase();
    if (property && value) declarations.set(property, value);
  }
  return declarations;
}

// ---------------------------------------------------------------------------
// Colors
// ---------------------------------------------------------------------------

const opaqueColor = (r: number, g: number, b: number): RgbaColor => ({ r, g, b, a: 1 });

/** Light and white-ish named colors (and a few common dark ones). Other names are UNKNOWN_COLOR. */
const NAMED_COLORS: Record<string, RgbaColor> = {
  white: opaqueColor(255, 255, 255),
  snow: opaqueColor(255, 250, 250),
  ivory: opaqueColor(255, 255, 240),
  ghostwhite: opaqueColor(248, 248, 255),
  whitesmoke: opaqueColor(245, 245, 245),
  floralwhite: opaqueColor(255, 250, 240),
  mintcream: opaqueColor(245, 255, 250),
  azure: opaqueColor(240, 255, 255),
  honeydew: opaqueColor(240, 255, 240),
  seashell: opaqueColor(255, 245, 238),
  aliceblue: opaqueColor(240, 248, 255),
  lavenderblush: opaqueColor(255, 240, 245),
  linen: opaqueColor(250, 240, 230),
  oldlace: opaqueColor(253, 245, 230),
  beige: opaqueColor(245, 245, 220),
  cornsilk: opaqueColor(255, 248, 220),
  lightyellow: opaqueColor(255, 255, 224),
  lemonchiffon: opaqueColor(255, 250, 205),
  papayawhip: opaqueColor(255, 239, 213),
  mistyrose: opaqueColor(255, 228, 225),
  antiquewhite: opaqueColor(250, 235, 215),
  lavender: opaqueColor(230, 230, 250),
  gainsboro: opaqueColor(220, 220, 220),
  lightgray: opaqueColor(211, 211, 211),
  lightgrey: opaqueColor(211, 211, 211),
  silver: opaqueColor(192, 192, 192),
  gray: opaqueColor(128, 128, 128),
  grey: opaqueColor(128, 128, 128),
  black: opaqueColor(0, 0, 0),
  navy: opaqueColor(0, 0, 128),
  blue: opaqueColor(0, 0, 255),
  red: opaqueColor(255, 0, 0),
  green: opaqueColor(0, 128, 0),
  transparent: { r: 0, g: 0, b: 0, a: 0 },
};

/** Words in a `background` shorthand that are not colors. */
const BACKGROUND_KEYWORDS = new Set([
  "none", "repeat", "no-repeat", "repeat-x", "repeat-y", "space", "round", "center", "top", "bottom",
  "left", "right", "fixed", "scroll", "local", "cover", "contain", "auto", "padding-box", "border-box",
  "content-box", "inherit", "initial", "unset", "revert",
]);

function clampColorChannel(value: number): number {
  return Math.min(255, Math.max(0, Math.round(value)));
}

function parseColorChannel(token: string): number | null {
  const percent = token.endsWith("%");
  const value = Number.parseFloat(token);
  if (!Number.isFinite(value)) return null;
  return clampColorChannel(percent ? (value * 255) / 100 : value);
}

function parseColorAlpha(token: string | undefined): number {
  if (token === undefined) return 1;
  const percent = token.endsWith("%");
  const value = Number.parseFloat(token);
  if (!Number.isFinite(value)) return 1;
  return Math.min(1, Math.max(0, percent ? value / 100 : value));
}

function hslToRgb(hue: number, saturation: number, lightness: number): [number, number, number] {
  const s = saturation / 100;
  const l = lightness / 100;
  const chroma = (1 - Math.abs(2 * l - 1)) * s;
  const h = (((hue % 360) + 360) % 360) / 60;
  const x = chroma * (1 - Math.abs((h % 2) - 1));
  const [r1, g1, b1] =
    h < 1 ? [chroma, x, 0] : h < 2 ? [x, chroma, 0] : h < 3 ? [0, chroma, x] : h < 4 ? [0, x, chroma] : h < 5 ? [x, 0, chroma] : [chroma, 0, x];
  const m = l - chroma / 2;
  return [clampColorChannel((r1 + m) * 255), clampColorChannel((g1 + m) * 255), clampColorChannel((b1 + m) * 255)];
}

/**
 * Parses one CSS color: #rgb, #rgba, #rrggbb, #rrggbbaa, rgb()/rgba(), hsl()/hsla() or a name.
 * Returns null for "no color" (inherit, currentColor, empty) and UNKNOWN_COLOR for names we don't know.
 */
export function parseCssColor(value: string): ParsedColor | null {
  const color = value.trim().toLowerCase();
  if (!color || ["inherit", "initial", "unset", "revert", "currentcolor"].includes(color)) return null;

  const hex = color.match(/^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/);
  if (hex) {
    const digits = hex[1].length <= 4 ? [...hex[1]].map((d) => d + d).join("") : hex[1];
    const channel = (i: number) => Number.parseInt(digits.slice(i, i + 2), 16);
    return { r: channel(0), g: channel(2), b: channel(4), a: digits.length === 8 ? channel(6) / 255 : 1 };
  }

  const functional = color.match(/^(rgba?|hsla?)\(([^)]*)\)$/);
  if (functional) {
    const parts = functional[2].split(/[\s,/]+/).filter(Boolean);
    if (parts.length < 3) return UNKNOWN_COLOR;
    if (functional[1].startsWith("rgb")) {
      const [r, g, b] = parts.slice(0, 3).map(parseColorChannel);
      if (r === null || g === null || b === null) return UNKNOWN_COLOR;
      return { r, g, b, a: parseColorAlpha(parts[3]) };
    }
    const hue = Number.parseFloat(parts[0]);
    const saturation = Number.parseFloat(parts[1]);
    const lightness = Number.parseFloat(parts[2]);
    if (![hue, saturation, lightness].every(Number.isFinite)) return UNKNOWN_COLOR;
    const [r, g, b] = hslToRgb(hue, saturation, lightness);
    return { r, g, b, a: parseColorAlpha(parts[3]) };
  }

  return NAMED_COLORS[color] ?? UNKNOWN_COLOR;
}

/**
 * The color part of a `background` shorthand ("#003366 url(x.png) no-repeat"). A background image
 * counts as UNKNOWN_COLOR: white text over a picture may be perfectly readable.
 */
export function parseBackgroundShorthandColor(value: string): ParsedColor | null {
  if (/url\(/i.test(value) || /gradient\(/i.test(value)) return UNKNOWN_COLOR;
  const tokens = value.toLowerCase().match(/#[0-9a-f]{3,8}\b|(?:rgba?|hsla?)\([^)]*\)|[a-z-]+/g) ?? [];
  for (const token of tokens) {
    if (BACKGROUND_KEYWORDS.has(token)) continue;
    const parsed = parseCssColor(token);
    if (parsed !== null) return parsed;
  }
  return null;
}

/** White or nearly white (#fff, #fefefe, #f9f9f9, rgb(255,255,255), 'white'...) and not see-through. */
export function isNearWhiteColor(color: ParsedColor | null): boolean {
  if (color === null || color === UNKNOWN_COLOR) return false;
  return color.a > 0.05 && color.r >= 240 && color.g >= 240 && color.b >= 240;
}

/** A light background. No background at all means the white page of the email. */
export function isLightBackground(background: ParsedColor | null): boolean {
  if (background === null) return true;
  if (background === UNKNOWN_COLOR) return false;
  return background.r >= 200 && background.g >= 200 && background.b >= 200;
}

/** Fully (or almost fully) transparent text, e.g. `color: transparent` or `rgba(0,0,0,0)`. */
export function isTransparentColor(color: ParsedColor | null): boolean {
  return color !== null && color !== UNKNOWN_COLOR && color.a <= 0.05;
}

// ---------------------------------------------------------------------------
// Lengths and font sizes
// ---------------------------------------------------------------------------

const LENGTH = /^(-?(?:\d+\.?\d*|\.\d+))(px|pt|pc|in|cm|mm|q|em|rem|ex|ch|vw|vh|%)?$/;

/**
 * A CSS length in px. `em`/`ex`/`ch`/`%` are relative to `fontSizePx`; viewport units assume a
 * 1,000 px wide window. Unitless numbers are read as px (what email clients do in quirks mode).
 */
export function parseCssLengthPx(value: string, fontSizePx: number): number | null {
  const match = value.trim().toLowerCase().match(LENGTH);
  if (!match) return null;
  const amount = Number.parseFloat(match[1]);
  switch (match[2]) {
    case undefined:
    case "px":
      return amount;
    case "pt":
      return (amount * 4) / 3;
    case "pc":
      return amount * 16;
    case "in":
      return amount * 96;
    case "cm":
      return (amount * 96) / 2.54;
    case "mm":
      return (amount * 96) / 25.4;
    case "q":
      return (amount * 96) / 101.6;
    case "em":
      return amount * fontSizePx;
    case "rem":
      return amount * DEFAULT_FONT_SIZE_PX;
    case "ex":
    case "ch":
      return amount * fontSizePx * 0.5;
    case "vw":
    case "vh":
      return amount * 10;
    case "%":
      return (amount / 100) * fontSizePx;
    default:
      return null;
  }
}

const FONT_SIZE_KEYWORDS_PX: Record<string, number> = {
  "xx-small": 9,
  "x-small": 10,
  small: 13,
  medium: 16,
  large: 18,
  "x-large": 24,
  "xx-large": 32,
  "xxx-large": 48,
};

/** A `font-size` value in px, relative to the parent's size. Null when it can't be read. */
export function parseFontSizePx(value: string, parentFontSizePx: number): number | null {
  const size = value.trim().toLowerCase();
  if (size in FONT_SIZE_KEYWORDS_PX) return FONT_SIZE_KEYWORDS_PX[size];
  if (size === "smaller") return parentFontSizePx / 1.2;
  if (size === "larger") return parentFontSizePx * 1.2;
  const px = parseCssLengthPx(size, parentFontSizePx);
  return px === null || px < 0 ? null : px;
}

/** The size inside a `font` shorthand ("bold 1px/1px Arial", "0/0 a"). */
export function parseFontShorthandSizePx(value: string, parentFontSizePx: number): number | null {
  for (const token of value.toLowerCase().split(/\s+/)) {
    const sizePart = token.split("/")[0];
    const px = parseFontSizePx(sizePart, parentFontSizePx);
    // A bare number like the "700" in "700 12px Arial" is a weight, not a size; a bare 0 is a size.
    if (px !== null && (/[a-z%]$/.test(sizePart) || sizePart === "0")) return px;
  }
  return null;
}

/** All lengths in a multi-value property such as `margin: 0 0 0 -9999px`. */
export function parseCssLengthListPx(value: string, fontSizePx: number): number[] {
  return value
    .split(/\s+/)
    .map((token) => parseCssLengthPx(token, fontSizePx))
    .filter((px): px is number => px !== null);
}
