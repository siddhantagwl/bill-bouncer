/**
 * Which text on a PDF page a person can't see, worked out from the page's drawing instructions
 * (PDF.js operator list), in the order they're painted. OWNER: checks module.
 *
 * The text layer has no colors, so this follows the paint state alongside it:
 * - `pdf-invisible-text`: text drawn in an invisible text rendering mode (3 or 7), or fully transparent.
 * - `pdf-white-text`: text painted in (nearly) the same color as what's behind it: the white page,
 *   or a filled shape painted earlier underneath. White text on a dark band stays visible.
 * - `pdf-covered-text`: text painted over afterwards by an opaque filled rectangle or an image.
 *
 * Positions are approximate (glyph boxes from font size and advance widths), which is plenty to
 * tell a note under a white box from a heading on a colored band. Annotations are not followed.
 * Nothing is executed or fetched: this only reads the instructions PDF.js already parsed.
 */
import { getResolvedPDFJS } from "unpdf";

type PdfjsModule = Awaited<ReturnType<typeof getResolvedPDFJS>>;
type Ops = PdfjsModule["OPS"];
type Matrix = [number, number, number, number, number, number];
type Box = { left: number; bottom: number; right: number; top: number };
type Rgb = [number, number, number];

export type PaintHiddenReason = "pdf-white-text" | "pdf-invisible-text" | "pdf-covered-text";

/** One text-showing instruction, where it landed, and whether a person could see it. */
export interface PaintedTextRun {
  text: string;
  box: Box;
  hidden: PaintHiddenReason | null;
}

interface PaintedArea {
  box: Box;
  /** Null for an image (its colors aren't known). */
  color: Rgb | null;
}

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
const WHITE: Rgb = [1, 1, 1];
/** Two colors this close (on every channel, 0-1) look the same to a person. */
const SAME_COLOR_TOLERANCE = 0.1;
/** Below this opacity a fill doesn't hide what's under it, and text isn't legible. */
const MIN_OPACITY = 0.5;
const INVISIBLE_ALPHA = 0.05;
/** A shape covers text when at least this share of the text's box lies inside it. */
const COVERED_SHARE = 0.9;
/** Glyph boxes, as a share of the font size, from the baseline. */
const GLYPH_DESCENT = 0.2;
const GLYPH_ASCENT = 0.75;

function multiply(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[1] * n[2],
    m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2],
    m[2] * n[1] + m[3] * n[3],
    m[4] * n[0] + m[5] * n[2] + n[4],
    m[4] * n[1] + m[5] * n[3] + n[5],
  ];
}

function applyToPoint(m: Matrix, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

function boxOfPoints(points: [number, number][]): Box {
  const xs = points.map((point) => point[0]);
  const ys = points.map((point) => point[1]);
  return { left: Math.min(...xs), bottom: Math.min(...ys), right: Math.max(...xs), top: Math.max(...ys) };
}

function transformBox(m: Matrix, box: Box): Box {
  return boxOfPoints([
    applyToPoint(m, box.left, box.bottom),
    applyToPoint(m, box.right, box.bottom),
    applyToPoint(m, box.left, box.top),
    applyToPoint(m, box.right, box.top),
  ]);
}

function boxArea(box: Box): number {
  return Math.max(0, box.right - box.left) * Math.max(0, box.top - box.bottom);
}

function shareInside(inner: Box, outer: Box): number {
  const area = boxArea(inner);
  if (area === 0) return 0;
  const overlap: Box = {
    left: Math.max(inner.left, outer.left),
    bottom: Math.max(inner.bottom, outer.bottom),
    right: Math.min(inner.right, outer.right),
    top: Math.min(inner.top, outer.top),
  };
  return boxArea(overlap) / area;
}

function boxContainsPoint(box: Box, x: number, y: number): boolean {
  return x >= box.left && x <= box.right && y >= box.bottom && y <= box.top;
}

function boxCenter(box: Box): [number, number] {
  return [(box.left + box.right) / 2, (box.bottom + box.top) / 2];
}

function readNumberList(value: unknown): number[] | null {
  if (!Array.isArray(value) && !ArrayBuffer.isView(value)) return null;
  const numbers = Array.from(value as ArrayLike<unknown>, Number);
  return numbers.every(Number.isFinite) ? numbers : null;
}

/** A matrix given as six numbers, or wrapped in a one-element array (PDF.js passes a Float32Array that way). */
function readMatrix(value: unknown): Matrix | null {
  const list = Array.isArray(value) && (Array.isArray(value[0]) || ArrayBuffer.isView(value[0])) ? value[0] : value;
  if (!Array.isArray(list) && !ArrayBuffer.isView(list)) return null;
  const numbers = Array.from(list as ArrayLike<unknown>, Number);
  return numbers.length >= 6 && numbers.slice(0, 6).every(Number.isFinite) ? (numbers.slice(0, 6) as Matrix) : null;
}

/** PDF.js gives fill colors as '#rrggbb'; gray and CMYK are converted before they reach the operator list. */
function readRgb(args: unknown[] | null): Rgb | null {
  const first = args?.[0];
  if (typeof first === "string" && /^#[0-9a-f]{6}$/i.test(first)) {
    return [1, 3, 5].map((at) => parseInt(first.slice(at, at + 2), 16) / 255) as Rgb;
  }
  if (args && args.length >= 3 && args.slice(0, 3).every((value) => typeof value === "number")) {
    const [r, g, b] = args as number[];
    const scale = Math.max(r, g, b) > 1 ? 255 : 1;
    return [r / scale, g / scale, b / scale];
  }
  return null;
}

function sameColor(a: Rgb, b: Rgb): boolean {
  return a.every((channel, index) => Math.abs(channel - b[index]) <= SAME_COLOR_TOLERANCE);
}

/** PDF.js path data: 0 moveTo (2 numbers), 1 lineTo (2), 2 curveTo (6), 3 quadraticCurveTo (4), 4 closePath (0). */
function pathIsStraightEdged(pathData: unknown): boolean {
  const data = Array.isArray(pathData) && (Array.isArray(pathData[0]) || ArrayBuffer.isView(pathData[0])) ? pathData[0] : pathData;
  if (!Array.isArray(data) && !ArrayBuffer.isView(data)) return false;
  const values = Array.from(data as ArrayLike<number>);
  const argumentCounts: Record<number, number> = { 0: 2, 1: 2, 2: 6, 3: 4, 4: 0 };
  for (let at = 0; at < values.length; ) {
    const op = values[at];
    if (op === 2 || op === 3) return false;
    const count = argumentCounts[op];
    if (count === undefined) return false;
    at += 1 + count;
  }
  return true;
}

interface GraphicsState {
  ctm: Matrix;
  fill: Rgb;
  stroke: Rgb;
  fillAlpha: number;
  renderMode: number;
  fontSize: number;
  charSpacing: number;
  wordSpacing: number;
  hScale: number;
  leading: number;
  rise: number;
}

interface TextGlyph {
  unicode?: string;
  width?: number;
  isSpace?: boolean;
}

/** Walks one page's operator list and returns every text run with its paint verdict. */
export function findPaintedTextRuns(fnArray: ArrayLike<number>, argsArray: ArrayLike<unknown[] | null>, OPS: Ops): PaintedTextRun[] {
  const fillOps = new Set([OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
  const imageOps = new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject, OPS.paintSolidColorImageMask]);
  const showOps = new Set([OPS.showText, OPS.showSpacedText, OPS.nextLineShowText, OPS.nextLineSetSpacingShowText]);

  let state: GraphicsState = { ctm: IDENTITY, fill: [0, 0, 0], stroke: [0, 0, 0], fillAlpha: 1, renderMode: 0, fontSize: 0, charSpacing: 0, wordSpacing: 0, hScale: 1, leading: 0, rise: 0 };
  const saved: GraphicsState[] = [];
  let textMatrix: Matrix = IDENTITY;
  let lineMatrix: Matrix = IDENTITY;
  let annotationDepth = 0;
  const painted: PaintedArea[] = [];
  const runs: PaintedTextRun[] = [];

  const moveText = (tx: number, ty: number) => {
    lineMatrix = multiply([1, 0, 0, 1, tx, ty], lineMatrix);
    textMatrix = lineMatrix;
  };

  const backgroundAt = (x: number, y: number): Rgb | null => {
    for (let index = painted.length - 1; index >= 0; index -= 1) {
      if (boxContainsPoint(painted[index].box, x, y)) return painted[index].color;
    }
    return WHITE;
  };

  const coverEarlierText = (area: Box) => {
    for (const run of runs) {
      if (run.hidden === null && shareInside(run.box, area) >= COVERED_SHARE) run.hidden = "pdf-covered-text";
    }
  };

  const showGlyphs = (glyphs: unknown) => {
    if (!Array.isArray(glyphs)) return;
    let advance = 0;
    let text = "";
    for (const glyph of glyphs as (TextGlyph | number)[]) {
      if (typeof glyph === "number") {
        advance += (-glyph / 1000) * state.fontSize * state.hScale;
        continue;
      }
      text += glyph.unicode ?? "";
      const width = ((glyph.width ?? 0) / 1000) * state.fontSize + state.charSpacing + (glyph.isSpace ? state.wordSpacing : 0);
      advance += width * state.hScale;
    }
    const size = Math.abs(state.fontSize);
    const local: Box = { left: Math.min(0, advance), right: Math.max(0, advance), bottom: state.rise - GLYPH_DESCENT * size, top: state.rise + GLYPH_ASCENT * size };
    const box = transformBox(multiply(textMatrix, state.ctm), local);
    textMatrix = multiply([1, 0, 0, 1, advance, 0], textMatrix);
    if (text.trim() === "") return;

    const invisibleMode = state.renderMode === 3 || state.renderMode === 7;
    const strokedOnly = state.renderMode === 1 || state.renderMode === 5;
    const color = strokedOnly ? state.stroke : state.fill;
    let hidden: PaintHiddenReason | null = null;
    if (invisibleMode || state.fillAlpha <= INVISIBLE_ALPHA) hidden = "pdf-invisible-text";
    else {
      const [x, y] = boxCenter(box);
      const behind = backgroundAt(x, y);
      if (behind !== null && sameColor(color, behind)) hidden = "pdf-white-text";
    }
    runs.push({ text, box, hidden });
  };

  for (let index = 0; index < fnArray.length; index += 1) {
    const fn = fnArray[index];
    const args = argsArray[index] ?? null;
    if (fn === OPS.beginAnnotation) annotationDepth += 1;
    else if (fn === OPS.endAnnotation) annotationDepth = Math.max(0, annotationDepth - 1);
    if (annotationDepth > 0) continue;

    switch (fn) {
      case OPS.save:
        saved.push(state);
        state = { ...state };
        break;
      case OPS.restore:
        state = saved.pop() ?? state;
        break;
      case OPS.transform: {
        const m = readMatrix(args);
        if (m) state = { ...state, ctm: multiply(m, state.ctm) };
        break;
      }
      case OPS.paintFormXObjectBegin: {
        saved.push(state);
        const m = readMatrix(args);
        state = { ...state, ctm: m ? multiply(m, state.ctm) : state.ctm };
        break;
      }
      case OPS.paintFormXObjectEnd:
        state = saved.pop() ?? state;
        break;
      case OPS.setFillRGBColor:
      case OPS.setFillGray:
      case OPS.setFillCMYKColor: {
        const color = readRgb(args);
        if (color) state = { ...state, fill: color };
        break;
      }
      case OPS.setStrokeRGBColor:
      case OPS.setStrokeGray:
      case OPS.setStrokeCMYKColor: {
        const color = readRgb(args);
        if (color) state = { ...state, stroke: color };
        break;
      }
      case OPS.setGState: {
        const entries = Array.isArray(args?.[0]) ? (args[0] as unknown[]) : [];
        for (const entry of entries) {
          if (Array.isArray(entry) && entry[0] === "ca" && typeof entry[1] === "number") state = { ...state, fillAlpha: entry[1] };
        }
        break;
      }
      case OPS.setTextRenderingMode:
        state = { ...state, renderMode: Number(args?.[0] ?? 0) };
        break;
      case OPS.beginText:
        textMatrix = IDENTITY;
        lineMatrix = IDENTITY;
        break;
      case OPS.setFont:
        state = { ...state, fontSize: Number(args?.[1] ?? state.fontSize) || 0 };
        break;
      case OPS.setCharSpacing:
        state = { ...state, charSpacing: Number(args?.[0] ?? 0) || 0 };
        break;
      case OPS.setWordSpacing:
        state = { ...state, wordSpacing: Number(args?.[0] ?? 0) || 0 };
        break;
      case OPS.setHScale:
        state = { ...state, hScale: (Number(args?.[0] ?? 100) || 0) / 100 };
        break;
      case OPS.setLeading:
        state = { ...state, leading: Number(args?.[0] ?? 0) || 0 };
        break;
      case OPS.setTextRise:
        state = { ...state, rise: Number(args?.[0] ?? 0) || 0 };
        break;
      case OPS.setTextMatrix: {
        const m = readMatrix(args);
        if (m) {
          textMatrix = m;
          lineMatrix = m;
        }
        break;
      }
      case OPS.moveText:
        moveText(Number(args?.[0] ?? 0) || 0, Number(args?.[1] ?? 0) || 0);
        break;
      case OPS.setLeadingMoveText: {
        const ty = Number(args?.[1] ?? 0) || 0;
        state = { ...state, leading: -ty };
        moveText(Number(args?.[0] ?? 0) || 0, ty);
        break;
      }
      case OPS.nextLine:
        moveText(0, -state.leading);
        break;
      case OPS.constructPath: {
        const paintOp = Number(args?.[0]);
        const minMax = readNumberList(args?.[2]);
        if (!fillOps.has(paintOp) || !minMax || minMax.length < 4 || state.fillAlpha < MIN_OPACITY) break;
        const box = transformBox(state.ctm, { left: minMax[0], bottom: minMax[1], right: minMax[2], top: minMax[3] });
        if (pathIsStraightEdged(args?.[1])) coverEarlierText(box);
        painted.push({ box, color: state.fill });
        break;
      }
      default:
        if (imageOps.has(fn)) {
          const box = transformBox(state.ctm, { left: 0, bottom: 0, right: 1, top: 1 });
          if (state.fillAlpha >= MIN_OPACITY) coverEarlierText(box);
          painted.push({ box, color: null });
        } else if (showOps.has(fn)) {
          if (fn === OPS.nextLineSetSpacingShowText) {
            state = { ...state, wordSpacing: Number(args?.[0] ?? 0) || 0, charSpacing: Number(args?.[1] ?? 0) || 0 };
          }
          if (fn === OPS.nextLineShowText || fn === OPS.nextLineSetSpacingShowText) moveText(0, -state.leading);
          showGlyphs(fn === OPS.nextLineSetSpacingShowText ? args?.[2] : args?.[0]);
        }
    }
  }
  return runs;
}

function collapseSpaces(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * Whether a text-layer item is hidden, and why: the runs painted where the item sits (by its
 * center), preferring a run with the same words. A visible run with the item's words wins.
 */
export function findHiddenRunForItem(runs: PaintedTextRun[], item: { str: string; x: number; y: number; width: number; height: number }): PaintHiddenReason | null {
  const centerX = item.x + item.width / 2;
  const centerY = item.y + item.height * 0.3;
  const tolerance = 1;
  const underItem = runs.filter((run) =>
    boxContainsPoint({ left: run.box.left - tolerance, bottom: run.box.bottom - tolerance, right: run.box.right + tolerance, top: run.box.top + tolerance }, centerX, centerY),
  );
  const words = collapseSpaces(item.str);
  const sameWords = underItem.filter((run) => {
    const runWords = collapseSpaces(run.text);
    return runWords !== "" && (runWords.includes(words) || words.includes(runWords));
  });
  const candidates = sameWords.length > 0 ? sameWords : underItem;
  if (candidates.some((run) => run.hidden === null)) return null;
  return candidates[0]?.hidden ?? null;
}
