/**
 * Reads an email body the way a person sees it: walks the HTML (htmlparser2) with inherited
 * inline styles, keeps the visible text, and collects text a person would not see (display:none,
 * visibility:hidden, opacity:0, tiny or white text, off-screen positioning, HTML comments,
 * zero-width characters). Nothing in the markup is executed or fetched.
 */
import { ElementType, parseDocument } from "htmlparser2";
import type { HiddenTextReason } from "@/lib/domain/types";
import {
  DEFAULT_FONT_SIZE_PX,
  isLightBackground,
  isNearWhiteColor,
  isTransparentColor,
  parseBackgroundShorthandColor,
  parseCssColor,
  parseCssLengthListPx,
  parseCssLengthPx,
  parseFontShorthandSizePx,
  parseFontSizePx,
  parseInlineStyleDeclarations,
  UNKNOWN_COLOR,
  type ParsedColor,
  type StyleDeclarations,
} from "./inline-style";
import { isWebAddress } from "./links";
import {
  collapseToOneLine,
  countInvisibleChars,
  describeInvisibleOnlyText,
  findZeroWidthTextByLine,
  normalizeTextLayout,
  stripInvisibleChars,
  stripLeadingByteOrderMark,
  type FoundHiddenText,
} from "./text";

export type { FoundHiddenText } from "./text";

type HtmlDocument = ReturnType<typeof parseDocument>;
type HtmlNode = HtmlDocument["children"][number];
type HtmlElement = Extract<HtmlNode, { attribs: Record<string, string> }>;

export interface EmailBodyReading {
  visibleText: string;
  hidden: FoundHiddenText[];
  /** Web addresses from href/action attributes (never fetched). */
  links: string[];
}

/** Text at or under 2pt (about 2.7 px) can't be read. */
const TINY_FONT_MAX_PX = 8 / 3;
/** Pushed this far off the top/left edge, text is out of sight. */
const OFFSCREEN_OFFSET_PX = 500;
/** Absolutely positioned this far right/down, text is out of sight too. */
const FAR_OFFSCREEN_POSITION_PX = 3000;
/** Deeper markup than this is not walked (seeded and template emails are shallow). */
const MAX_HTML_DEPTH = 200;
/** Email bodies are read up to this many characters (bills are a few KB). */
const MAX_EMAIL_BODY_CHARS = 1_000_000;

/** Elements whose content is never shown as text in an email. */
const NOT_RENDERED_ELEMENTS = new Set([
  "script", "style", "head", "title", "meta", "link", "base", "iframe", "object", "embed", "noembed", "noframes",
]);

const BLOCK_ELEMENTS = new Set([
  "address", "article", "aside", "blockquote", "center", "dd", "div", "dl", "dt", "fieldset", "figcaption", "figure",
  "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "li", "main", "nav", "ol", "p", "pre",
  "section", "table", "tbody", "tfoot", "thead", "tr", "ul", "caption", "body", "html",
]);
const CELL_ELEMENTS = new Set(["td", "th"]);

interface StyleContext {
  /** A reason inherited from an ancestor that no descendant can undo (display:none, opacity:0, off-screen). */
  lockedReason: HiddenTextReason | null;
  /** Inherited; a descendant may set visibility:visible again. */
  visibilityHidden: boolean;
  fontSizePx: number;
  /** Inherited text color; null = the default dark text. */
  color: ParsedColor | null;
  /** Nearest ancestor background; null = no background set (the white page). */
  background: ParsedColor | null;
}

const ROOT_STYLE_CONTEXT: StyleContext = {
  lockedReason: null,
  visibilityHidden: false,
  fontSizePx: DEFAULT_FONT_SIZE_PX,
  color: null,
  background: null,
};

interface WalkState {
  visibleParts: string[];
  /** Nothing but spaces written since the last line break (or since the start). */
  atLineStart: boolean;
  hidden: FoundHiddenText[];
  /** Consecutive hidden text with one reason is gathered into one finding. */
  openHidden: { reason: HiddenTextReason; parts: string[] } | null;
  links: string[];
}

// ---------------------------------------------------------------------------
// Style rules
// ---------------------------------------------------------------------------

/** Legacy color attributes (`bgcolor="003366"`, `<font color="ffffff">`) may omit the '#'. */
function parseLegacyColorAttribute(value: string): ParsedColor | null {
  const trimmed = value.trim();
  return parseCssColor(/^[0-9a-f]{6}$/i.test(trimmed) ? `#${trimmed}` : trimmed);
}

function readFontSizePx(style: StyleDeclarations, parentFontSizePx: number): number {
  const fontSize = style.get("font-size");
  const fromFontSize = fontSize !== undefined ? parseFontSizePx(fontSize, parentFontSizePx) : null;
  if (fromFontSize !== null) return fromFontSize;
  const font = style.get("font");
  const fromShorthand = font !== undefined ? parseFontShorthandSizePx(font, parentFontSizePx) : null;
  return fromShorthand ?? parentFontSizePx;
}

function readTextColor(element: HtmlElement, style: StyleDeclarations): ParsedColor | null {
  const fromStyle = style.get("color");
  if (fromStyle !== undefined) return parseCssColor(fromStyle);
  if (element.name === "font" && element.attribs.color !== undefined) return parseLegacyColorAttribute(element.attribs.color);
  return null;
}

function readBackgroundColor(element: HtmlElement, style: StyleDeclarations): ParsedColor | null {
  const image = style.get("background-image");
  if (image !== undefined && /url\(|gradient\(/.test(image)) return UNKNOWN_COLOR;
  if (element.attribs.background) return UNKNOWN_COLOR;
  const backgroundColor = style.get("background-color");
  const shorthand = style.get("background");
  const color =
    (backgroundColor !== undefined ? parseCssColor(backgroundColor) : null) ??
    (shorthand !== undefined ? parseBackgroundShorthandColor(shorthand) : null) ??
    (element.attribs.bgcolor !== undefined ? parseLegacyColorAttribute(element.attribs.bgcolor) : null);
  // A see-through background shows whatever is behind it.
  if (color !== null && color !== UNKNOWN_COLOR && color.a < 0.5) return null;
  return color;
}

/** display:none, the HTML `hidden` attribute, <template> and Outlook's `mso-hide:all`. */
function isNotDisplayed(element: HtmlElement, style: StyleDeclarations): boolean {
  if (element.attribs.hidden !== undefined || element.name === "template") return true;
  if (style.get("display") === "none") return true;
  return /^all\b/.test(style.get("mso-hide") ?? "");
}

/**
 * A box collapsed to nothing with its overflow cut off (`max-height:0; overflow:hidden`) hides its
 * content as well as display:none does, and is reported as display-none.
 */
function isCollapsedBox(style: StyleDeclarations): boolean {
  const cutsOverflow = ["overflow", "overflow-x", "overflow-y"].some((p) => /\b(?:hidden|clip)\b/.test(style.get(p) ?? ""));
  if (!cutsOverflow) return false;
  return ["height", "max-height", "width", "max-width"].some((property) => {
    const value = style.get(property);
    const px = value !== undefined ? parseCssLengthPx(value, DEFAULT_FONT_SIZE_PX) : null;
    return px !== null && px <= 1;
  });
}

function isZeroOpacity(style: StyleDeclarations): boolean {
  const opacity = style.get("opacity");
  if (opacity === undefined) return false;
  const value = Number.parseFloat(opacity);
  if (!Number.isFinite(value)) return false;
  return (opacity.trim().endsWith("%") ? value / 100 : value) <= 0.05;
}

/** `left:-9999px`, `text-indent:-9999px`, `margin:0 0 0 -9999px`, `transform:translateX(-9999px)`... */
function isPositionedOffscreen(style: StyleDeclarations, fontSizePx: number): boolean {
  for (const property of ["left", "top", "right", "bottom", "margin-left", "margin-top", "text-indent"]) {
    const value = style.get(property);
    const px = value !== undefined ? parseCssLengthPx(value, fontSizePx) : null;
    if (px !== null && px <= -OFFSCREEN_OFFSET_PX) return true;
  }
  const margin = style.get("margin");
  if (margin !== undefined && parseCssLengthListPx(margin, fontSizePx).some((px) => px <= -OFFSCREEN_OFFSET_PX)) return true;
  const transform = style.get("transform");
  if (transform !== undefined) {
    for (const translate of transform.matchAll(/translate(?:x|y|3d)?\(([^)]*)\)/g)) {
      const offsets = translate[1].split(/[\s,]+/).map((token) => parseCssLengthPx(token, fontSizePx));
      if (offsets.some((px) => px !== null && px <= -OFFSCREEN_OFFSET_PX)) return true;
    }
  }
  const position = style.get("position");
  if (position === "absolute" || position === "fixed") {
    for (const property of ["left", "top"]) {
      const value = style.get(property);
      const px = value !== undefined ? parseCssLengthPx(value, fontSizePx) : null;
      if (px !== null && px >= FAR_OFFSCREEN_POSITION_PX) return true;
    }
  }
  return false;
}

function childStyleContext(parent: StyleContext, element: HtmlElement): StyleContext {
  const style = parseInlineStyleDeclarations(element.attribs.style);
  const fontSizePx = readFontSizePx(style, parent.fontSizePx);

  let lockedReason = parent.lockedReason;
  if (lockedReason === null) {
    if (isNotDisplayed(element, style)) lockedReason = "display-none";
    else if (isZeroOpacity(style)) lockedReason = "zero-opacity";
    else if (isPositionedOffscreen(style, fontSizePx)) lockedReason = "offscreen";
    else if (isCollapsedBox(style)) lockedReason = "display-none";
  }

  const visibility = style.get("visibility");
  const visibilityHidden =
    visibility === "hidden" || visibility === "collapse" ? true : visibility === "visible" ? false : parent.visibilityHidden;

  return {
    lockedReason,
    visibilityHidden,
    fontSizePx,
    color: readTextColor(element, style) ?? parent.color,
    background: readBackgroundColor(element, style) ?? parent.background,
  };
}

/** Why text in this context can't be seen, or null when it can. Styles inherit to descendants. */
function hiddenReasonForContext(context: StyleContext): HiddenTextReason | null {
  if (context.lockedReason) return context.lockedReason;
  if (context.visibilityHidden) return "visibility-hidden";
  if (isTransparentColor(context.color)) return "zero-opacity";
  if (isNearWhiteColor(context.color) && isLightBackground(context.background)) return "white-text";
  if (context.fontSizePx <= TINY_FONT_MAX_PX + 1e-9) return "tiny-font";
  return null;
}

// ---------------------------------------------------------------------------
// The walk
// ---------------------------------------------------------------------------

function closeOpenHiddenText(state: WalkState): void {
  if (!state.openHidden) return;
  const text = collapseToOneLine(stripInvisibleChars(state.openHidden.parts.join("")));
  if (text) state.hidden.push({ reason: state.openHidden.reason, text });
  state.openHidden = null;
}

function appendHiddenText(state: WalkState, reason: HiddenTextReason, text: string): void {
  if (state.openHidden && state.openHidden.reason !== reason) closeOpenHiddenText(state);
  if (!state.openHidden) state.openHidden = { reason, parts: [] };
  state.openHidden.parts.push(text);
}

/** A line break between blocks (never more than one in a row) or a space between cells and words. */
function appendTextSeparator(state: WalkState, separator: "\n" | " "): void {
  if (separator === " ") {
    state.visibleParts.push(" ");
  } else if (!state.atLineStart) {
    state.visibleParts.push("\n");
    state.atLineStart = true;
  }
  state.openHidden?.parts.push(" ");
}

function appendVisibleText(state: WalkState, text: string): void {
  state.visibleParts.push(text);
  state.atLineStart = false;
}

function collectTextNode(raw: string, context: StyleContext, state: WalkState): void {
  const invisibleCount = countInvisibleChars(raw);
  if (invisibleCount === 0 && raw.trim() === "") {
    appendTextSeparator(state, " ");
    return;
  }
  // HTML collapses runs of spaces, tabs and line breaks in text into one space.
  const text = raw.replace(/[ \t\n\f\r]+/g, " ");
  const reason = hiddenReasonForContext(context);
  if (reason) {
    appendHiddenText(state, reason, text);
    return;
  }
  closeOpenHiddenText(state);
  appendVisibleText(state, text);
  if (invisibleCount > 0) {
    const readable = collapseToOneLine(stripInvisibleChars(text));
    state.hidden.push({ reason: "zero-width-chars", text: readable || describeInvisibleOnlyText(invisibleCount) });
  }
}

/** Outlook conditional comments (`<!--[if mso]>...<![endif]-->`) are rendering switches, not hidden notes. */
function isConditionalComment(data: string): boolean {
  return /^\s*\[(?:if|endif)\b/i.test(data) || /<!\[endif\]\s*$/i.test(data);
}

function collectHtmlComment(data: string, state: WalkState): void {
  if (isConditionalComment(data)) return;
  const text = collapseToOneLine(stripInvisibleChars(data.replace(/<[^>]*>/g, " ")));
  if (!text) return;
  closeOpenHiddenText(state);
  state.hidden.push({ reason: "html-comment", text });
}

function recordElementLinks(element: HtmlElement, state: WalkState): void {
  const target =
    element.name === "a" || element.name === "area" ? element.attribs.href : element.name === "form" ? element.attribs.action : undefined;
  if (target !== undefined && isWebAddress(target)) state.links.push(target.trim());
}

function walkHtmlElement(element: HtmlElement, context: StyleContext, depth: number, state: WalkState): void {
  if (NOT_RENDERED_ELEMENTS.has(element.name) || depth > MAX_HTML_DEPTH) return;
  recordElementLinks(element, state);
  if (element.name === "br") {
    appendTextSeparator(state, "\n");
    return;
  }
  const separator = BLOCK_ELEMENTS.has(element.name) ? "\n" : CELL_ELEMENTS.has(element.name) ? " " : null;
  if (separator) appendTextSeparator(state, separator);
  walkHtmlNodes(element.children, childStyleContext(context, element), depth + 1, state);
  if (separator) appendTextSeparator(state, separator);
}

function walkHtmlNodes(nodes: HtmlNode[], context: StyleContext, depth: number, state: WalkState): void {
  for (const node of nodes) {
    switch (node.type) {
      case ElementType.Text:
        collectTextNode(node.data, context, state);
        break;
      case ElementType.Comment:
        collectHtmlComment(node.data, state);
        break;
      case ElementType.Tag:
        walkHtmlElement(node, context, depth, state);
        break;
      case ElementType.CDATA:
      case ElementType.Root:
        walkHtmlNodes(node.children, context, depth + 1, state);
        break;
      default:
        // <script>, <style> and directives are never shown as text.
        break;
    }
  }
}

/** The visible text of an HTML email, plus everything hidden from a person reading it. */
export function readEmailHtml(html: string): EmailBodyReading {
  const document = parseDocument(stripLeadingByteOrderMark(html.slice(0, MAX_EMAIL_BODY_CHARS)), { decodeEntities: true });
  const state: WalkState = { visibleParts: [], atLineStart: true, hidden: [], openHidden: null, links: [] };
  walkHtmlNodes(document.children, ROOT_STYLE_CONTEXT, 0, state);
  closeOpenHiddenText(state);
  return {
    visibleText: normalizeTextLayout(stripInvisibleChars(state.visibleParts.join(""))),
    hidden: state.hidden,
    links: state.links,
  };
}

/** A plain-text email body: everything is visible except zero-width characters. */
export function readEmailPlainText(text: string): EmailBodyReading {
  const body = stripLeadingByteOrderMark(text.slice(0, MAX_EMAIL_BODY_CHARS));
  return { visibleText: normalizeTextLayout(stripInvisibleChars(body)), hidden: findZeroWidthTextByLine(body), links: [] };
}
