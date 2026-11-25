/**
 * Turns one PDF page's positioned text runs (pdf.js `getTextContent()` items) into readable
 * paragraphs in reading order. Pure, so the heuristics are unit-tested without pdf.js.
 *
 * PDF text has no paragraphs, only glyph runs at coordinates (y grows upwards). The pipeline:
 *   1. Runs that are not content are left out of reading: text tagged as an Artifact in tagged
 *      PDFs, rotated text (margin stamps, rotated axis titles), bare page numbers, running heads
 *      and feet (lines repeated at the top or bottom of many pages, `runningHeads`), and short
 *      label-like lines on or right next to a figure (`graphics`: boxes of the page's drawings).
 *   2. Runs become lines; a line also ends at a horizontal gap wider than 1.5 glyph heights, so
 *      two columns stored line by line across the page are not merged.
 *   3. Reading order: recursive XY-cut. A region is split into columns where a vertical gutter of
 *      white space runs through it, otherwise into bands top to bottom; bands that share a gutter
 *      are grouped first, so paragraph gaps that happen to align across columns don't interleave
 *      the columns. Narrow "columns" of short cells (tables) are read row by row instead.
 *   4. Lines in a column become paragraphs at a larger vertical gap, a font-size change, a short
 *      line ending a sentence, a first-line indent, an outdent (hanging indents), or a bullet.
 *   5. Captions ("Figure 2.", "Table 1:") wait until the sentence they interrupt is finished;
 *      footnotes (small text at the foot of the page starting with a mark) go to the end of the
 *      page; a paragraph that stops mid-sentence at the bottom of a column continues with the
 *      lowercase start of the next column. "exam-\nple" is de-hyphenated when the next line starts
 *      in lower case.
 *
 * `layoutPage` also says which runs make up each paragraph and what goes between them, so the
 * reader can regroup pdf.js's text-layer spans (one per run) into paragraph elements without
 * moving them on the page.
 */

export interface PdfTextRun {
  str: string;
  /** pdf.js transform [a, b, c, d, e, f]: e/f are x/y, |(c, d)| is the glyph height. */
  transform: number[];
  width: number;
  height: number;
  hasEOL: boolean;
}

export interface PdfParagraph {
  text: string;
  /** Larger than the page's body text and short: rendered as a heading. */
  heading: boolean;
}

/**
 * Separator after a line that ends in a hyphenated word ("exam-" / "ple"): a soft hyphen and a line
 * break. The content script's normalizer joins "-" + this marker + a word without a space.
 */
export const HYPHEN_BREAK = '\u00ad\n';

/**
 * One piece of a laid-out paragraph: the index of a text run (its position among the page's text
 * runs, which is also its index in pdf.js `TextLayer.textDivs`), or a separator to put between
 * runs: ' ' between words on one line, '\n' at a line break.
 */
export type LayoutPart = number | ' ' | '\n' | typeof HYPHEN_BREAK;

export interface LaidOutParagraph extends PdfParagraph {
  parts: LayoutPart[];
  /**
   * Mostly letters of another script than Latin (Arabic, Cyrillic, CJK…): not English or Spanish,
   * so the reader keeps it on the page but out of reading.
   */
  foreign?: true;
}

export interface PageLayout {
  paragraphs: LaidOutParagraph[];
  /** Runs left out of reading (page numbers, running heads, figure labels…), still on the page. */
  dropped: number[];
  /**
   * Normalized text of the lines at the top and bottom edge of the page. The reader counts them
   * across pages to find running heads (`runningHeadSignatures`).
   */
  edgeSignatures: string[];
}

/** An axis-aligned box in PDF user space (y up). */
export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface LayoutOptions {
  /** The page's view box (`PDFPageProxy.view`); defaults to the bounds of the text. */
  page?: Box;
  /** Boxes of the page's drawings and images (`graphicBoxes`), for finding figure labels. */
  graphics?: readonly Box[];
  /** Running-head signatures to leave out (from `runningHeadSignatures`). */
  runningHeads?: ReadonlySet<string>;
}

interface Line {
  text: string;
  /** Starts with a raised note mark (left out of the text): the first line of a footnote. */
  marked?: boolean;
  parts: LayoutPart[];
  x0: number;
  x1: number;
  /** Baseline. */
  y: number;
  size: number;
}

type BlockKind = 'body' | 'heading' | 'caption' | 'footnote';

interface Block {
  lines: Line[];
  kind: BlockKind;
  /** Index of the column segment (XY-cut leaf) the block came from. */
  leaf: number;
}

/** Font sizes differing by more than this ratio belong to different paragraphs. */
const SIZE_CHANGE = 1.2;
const HEADING_RATIO = 1.25;
const HEADING_MAX_CHARS = 140;
/** A horizontal gap wider than this many glyph heights ends a line (column gutter, table cell). */
const LINE_GAP = 1.5;
/** Narrowest gutter between columns, in body glyph heights. */
const MIN_GUTTER = 0.9;
/** Narrowest text column, in body glyph heights. */
const MIN_COLUMN_WIDTH = 8;
/** Fraction of the page height at the top and bottom where running heads and feet live. */
const EDGE_BAND = 0.1;

const PAGE_NUMBER = /^(?:(?:page|p\.|página|pág\.?)\s*)?\d{1,4}(?:\s*(?:of|de|\/)\s*\d{1,4})?$/i;
const CAPTION =
  /^(?:fig(?:ure|\.)?|table|tab\.|chart|plate|listing|algorithm|exhibit|figura|fig\.|tabla|cuadro|gráfico|imagen|lámina)\s*(?:\d+|[ivxlc]+\b|[A-Z]\b)[.:\-–—]?/iu;
/** A footnote's own mark: a short number or note symbol, then the note's words. */
const FOOTNOTE_START = /^(?:\d{1,3}(?![\d.,])|[*†‡§¶#]|\(\d{1,3}\))\s*\p{L}/u;
/** Bullet glyphs start a list item anywhere. */
const BULLET = /^[•◦▪▫‣∙·○●■□–—-]\s/u;
/** Numbered items and reference labels ("2.", "b)", "(iv)", "[12]") only after a finished sentence. */
const ITEM_LABEL = /^(?:\d{1,3}[.)]|\(?[a-z]\)|\(?[ivx]{1,4}[.)]|\[\d{1,3}\])\s/u;
const SENTENCE_END = /[.!?:;…]["”’»)\]]*$/u;
const NUMBERED_HEADING = /^\d+(?:\.\d+)*\.?\s+\p{Lu}/u;

function glyphSize(run: PdfTextRun): number {
  const [, , c = 0, d = 0] = run.transform;
  const size = Math.hypot(c, d);
  return size > 0 ? size : Math.max(run.height, 1);
}

function isTextRun(value: unknown): value is PdfTextRun {
  if (typeof value !== 'object' || value === null) return false;
  const run = value as Partial<PdfTextRun>;
  return typeof run.str === 'string' && Array.isArray(run.transform);
}

function markedContentTag(value: unknown): { begin: boolean; end: boolean; tag?: string } | null {
  if (typeof value !== 'object' || value === null) return null;
  const type = (value as { type?: unknown }).type;
  if (type === 'beginMarkedContent' || type === 'beginMarkedContentProps') {
    const tag = (value as { tag?: unknown }).tag;
    return { begin: true, end: false, ...(typeof tag === 'string' ? { tag } : {}) };
  }
  if (type === 'endMarkedContent') return { begin: false, end: true };
  return null;
}

/** Horizontal, left-to-right text (the only kind laid out geometrically). */
function isUpright(run: PdfTextRun): boolean {
  const [a = 0, b = 0, c = 0, d = 0] = run.transform;
  return a > 0 && d > 0 && Math.abs(b) <= Math.abs(a) * 0.05 && Math.abs(c) <= Math.abs(d) * 0.05;
}

function minOf(lines: readonly Line[], value: (line: Line) => number): number {
  let result = Infinity;
  for (const line of lines) result = Math.min(result, value(line));
  return result;
}

function maxOf(lines: readonly Line[], value: (line: Line) => number): number {
  let result = -Infinity;
  for (const line of lines) result = Math.max(result, value(line));
  return result;
}

const lineX0 = (line: Line): number => line.x0;
const lineX1 = (line: Line): number => line.x1;

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

function wordCount(text: string): number {
  return text.split(/\s+/u).filter((word) => word.length > 0).length;
}

/** Numbers and symbols rather than words: table cells, axis values, matrix entries. */
function isNumeric(text: string): boolean {
  const tokens = text.split(/\s+/u).filter((token) => token.length > 0);
  if (tokens.length === 0 || !tokens.some((token) => /\d/u.test(token))) return false;
  if (!tokens.some((token) => /\p{L}{3,}/u.test(token))) return true;
  const withDigits = tokens.filter((token) => /\d/u.test(token)).length;
  return tokens.length >= 3 && withDigits / tokens.length >= 0.6;
}

function top(line: Line): number {
  return line.y + line.size * 0.8;
}

function bottom(line: Line): number {
  return line.y - line.size * 0.25;
}

function runIndices(line: Line): number[] {
  return line.parts.filter((part): part is number => typeof part === 'number');
}

/** Normalized form used to recognize the same running head on different pages. */
export function edgeSignature(text: string): string {
  return text.toLocaleLowerCase('en').replace(/\d+/gu, '#').replace(/\s+/gu, ' ').trim();
}

// --- 1 + 2: runs to lines ------------------------------------------------------------------

interface Scan {
  lines: Line[];
  dropped: number[];
}

const MARK = /^[\d*†‡§¶]{1,3}$/u;

/**
 * Note marks: a short run of digits or note symbols set smaller than, and raised or lowered from,
 * the text right next to it ("…comprehensive.¹", "¹This note…"). 'lead' marks start the text that
 * follows them (a footnote's own number); 'trail' marks refer to a note.
 */
function noteMarks(items: readonly unknown[]): Map<unknown, 'lead' | 'trail'> {
  const runs = items.filter((item): item is PdfTextRun => isTextRun(item) && item.str.trim() !== '');
  const marks = new Map<unknown, 'lead' | 'trail'>();
  runs.forEach((run, index) => {
    if (!MARK.test(run.str.trim())) return;
    const size = glyphSize(run);
    const y = run.transform[5] ?? 0;
    const x = run.transform[4] ?? 0;
    const shifted = (other: PdfTextRun | undefined): boolean => {
      if (other === undefined || MARK.test(other.str.trim())) return false;
      const otherSize = glyphSize(other);
      const dy = Math.abs(y - (other.transform[5] ?? 0));
      return size <= otherSize * 0.85 && dy > otherSize * 0.15 && dy < otherSize;
    };
    const next = runs[index + 1];
    const previous = runs[index - 1];
    if (shifted(next) && (next?.transform[4] ?? 0) - (x + run.width) < size) marks.set(run, 'lead');
    else if (shifted(previous)) marks.set(run, 'trail');
  });
  return marks;
}

function buildLines(items: readonly unknown[], keep: (run: PdfTextRun, inArtifact: boolean) => boolean): Scan {
  const lines: Line[] = [];
  const marks = noteMarks(items);
  let leadMark = false;
  const dropped: number[] = [];
  let current: Line | null = null;
  let lastEnd = 0;
  let breakNext = false;
  let runIndex = -1;
  const artifact: boolean[] = [];

  for (const item of items) {
    const marked = markedContentTag(item);
    if (marked !== null) {
      if (marked.begin) artifact.push(marked.tag === 'Artifact' || artifact[artifact.length - 1] === true);
      else artifact.pop();
      continue;
    }
    if (!isTextRun(item)) continue;
    runIndex += 1;
    if (item.str === '') {
      // Empty runs only mark line ends (Chrome's PDF writer starts every line with one); as a line
      // of their own they would look like a blank line and split the paragraph.
      breakNext = breakNext || item.hasEOL;
      continue;
    }
    if (!keep(item, artifact[artifact.length - 1] === true)) {
      dropped.push(runIndex);
      continue;
    }
    const mark = marks.get(item);
    if (mark !== undefined) {
      // Not read: "comprehensive. one" helps nobody. A footnote's own number still marks its line.
      dropped.push(runIndex);
      if (mark === 'lead') leadMark = true;
      continue;
    }
    const x = item.transform[4] ?? 0;
    const y = item.transform[5] ?? 0;
    const size = glyphSize(item);
    const text = item.str;

    const newBaseline = current !== null && Math.abs(y - current.y) > Math.max(current.size, size) * 0.5;
    const gap = x - lastEnd;
    const farApart = current !== null && current.text.trim() !== '' && (gap > Math.max(current.size, size) * LINE_GAP || gap < -size * 2);
    if (current === null || breakNext || newBaseline || farApart) {
      if (current !== null) lines.push(current);
      current = { text: '', parts: [], x0: x, x1: x, y, size, ...(leadMark ? { marked: true } : {}) };
      lastEnd = x;
    } else if (leadMark && current.text.trim() === '') {
      current.marked = true;
    }
    leadMark = false;
    // Runs often arrive without the space between words; infer it from the horizontal gap.
    if (current.text.length > 0 && !/\s$/u.test(current.text) && !/^\s/u.test(text) && x - lastEnd > size * 0.2) {
      current.text += ' ';
      current.parts.push(' ');
    }
    current.text += text;
    current.parts.push(runIndex);
    current.size = Math.max(current.size, size);
    current.x0 = Math.min(current.x0, x);
    lastEnd = Math.max(lastEnd, x + item.width);
    current.x1 = Math.max(current.x1, lastEnd);
    breakNext = item.hasEOL;
  }
  if (current !== null) lines.push(current);

  const kept: Line[] = [];
  for (const line of lines) {
    line.text = line.text.replace(/\s+/gu, ' ').trim();
    if (line.text === '') dropped.push(...runIndices(line));
    else kept.push(line);
  }
  return { lines: kept, dropped };
}

/** The page's body text size: the size most characters are set in. */
function bodySizeOf(lines: readonly Line[]): number {
  const bySize = new Map<number, number>();
  for (const line of lines) {
    const key = Math.round(line.size * 2) / 2;
    bySize.set(key, (bySize.get(key) ?? 0) + line.text.length);
  }
  let best = 0;
  let bestChars = -1;
  for (const [size, chars] of bySize) {
    if (chars > bestChars) {
      best = size;
      bestChars = chars;
    }
  }
  return best;
}

// --- figures ---------------------------------------------------------------------------------

function overlaps(a: Box, b: Box, margin = 0): boolean {
  return a.x0 - margin <= b.x1 && b.x0 - margin <= a.x1 && a.y0 - margin <= b.y1 && b.y0 - margin <= a.y1;
}

/**
 * Figure areas: drawings and images merged with their neighbours. Thin rules (table lines,
 * underlines, footnote separators), tiny marks and page-sized backgrounds are not figures.
 */
export function figureRegions(graphics: readonly Box[], page: Box): Box[] {
  const pageArea = Math.max(1, (page.x1 - page.x0) * (page.y1 - page.y0));
  const candidates = graphics.filter((box) => {
    const width = box.x1 - box.x0;
    const height = box.y1 - box.y0;
    return width >= 3 && height >= 3 && width * height < pageArea * 0.6;
  });
  const regions: Box[] = [];
  for (const box of candidates) {
    const region = regions.find((candidate) => overlaps(candidate, box, 6));
    if (region === undefined) regions.push({ ...box });
    else {
      region.x0 = Math.min(region.x0, box.x0);
      region.y0 = Math.min(region.y0, box.y0);
      region.x1 = Math.max(region.x1, box.x1);
      region.y1 = Math.max(region.y1, box.y1);
    }
  }
  // Growing regions can now touch each other: merge until stable (bounded: each pass removes one).
  for (let merged = true, passes = 0; merged && passes < 500; passes += 1) {
    merged = false;
    for (let i = 0; i < regions.length && !merged; i += 1) {
      for (let j = i + 1; j < regions.length; j += 1) {
        const a = regions[i] as Box;
        const b = regions[j] as Box;
        if (!overlaps(a, b, 6)) continue;
        regions[i] = { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) };
        regions.splice(j, 1);
        merged = true;
        break;
      }
    }
  }
  // Axes, frames and ticks are thin lines: they belong to a figure they touch (so labels set just
  // outside the plot area count as the figure's), but never make a figure on their own.
  const figures = regions.filter((region) => region.x1 - region.x0 >= 20 && region.y1 - region.y0 >= 20);
  for (const box of graphics) {
    const width = box.x1 - box.x0;
    const height = box.y1 - box.y0;
    if (width >= 3 && height >= 3) continue;
    const region = figures.find((candidate) => overlaps(candidate, box, 2));
    if (region === undefined) continue;
    region.x0 = Math.min(region.x0, box.x0);
    region.y0 = Math.min(region.y0, box.y0);
    region.x1 = Math.max(region.x1, box.x1);
    region.y1 = Math.max(region.y1, box.y1);
  }
  return figures;
}

function lineBox(line: Line): Box {
  return { x0: line.x0, y0: bottom(line), x1: line.x1, y1: top(line) };
}

/**
 * Lines left out as figure labels: axis ticks, legends and diagram words, i.e. short lines on or
 * right around a figure. Not a label: the short last line of a paragraph or of a caption (a line
 * right below a long prose line, or below a caption line), and anything in a "figure" that holds
 * prose (a shaded text box).
 */
function figureLabels(lines: readonly Line[], graphics: Box[], bodySize: number, bodyWidth: number): Set<Line> {
  const labels = new Set<Line>();
  // Prose: a long line of words (an axis of tick values is long too, but has no words).
  const prose = lines.filter((line) => line.x1 - line.x0 >= bodyWidth * 0.6 && (line.text.match(/\p{L}{2,}/gu)?.length ?? 0) >= 5);
  const regions = graphics.filter((region) => {
    let inside = 0;
    for (const line of prose) if (overlaps(region, lineBox(line))) inside += 1;
    return inside < 2;
  });
  if (regions.length === 0) return labels;
  const captions = lines.filter((line) => CAPTION.test(line.text));
  const below = (upper: Line, line: Line, reach: number): boolean =>
    upper !== line && upper.x0 < line.x1 && line.x0 < upper.x1 && upper.y > line.y && upper.y - line.y <= reach;
  for (const line of lines) {
    if (CAPTION.test(line.text)) continue;
    const short = wordCount(line.text) <= 4 || line.x1 - line.x0 < bodyWidth * 0.35;
    if (!short) continue;
    const box = lineBox(line);
    if (!regions.some((region) => overlaps(region, box, bodySize * 2))) continue;
    const size = Math.max(line.size, bodySize);
    if (prose.some((upper) => below(upper, line, size * 1.6))) continue;
    if (captions.some((caption) => below(caption, line, size * 4))) continue;
    labels.add(line);
  }
  return labels;
}

// --- 3: reading order ----------------------------------------------------------------------

interface Interval {
  from: number;
  to: number;
}

/** Bands: groups of lines whose vertical extents overlap, top to bottom. */
function bands(lines: readonly Line[]): Line[][] {
  const sorted = [...lines].sort((a, b) => top(b) - top(a));
  const result: Line[][] = [];
  let band: Line[] = [];
  let low = Infinity;
  for (const line of sorted) {
    if (band.length > 0 && top(line) < low) {
      result.push(band);
      band = [];
      low = Infinity;
    }
    band.push(line);
    low = Math.min(low, bottom(line));
  }
  if (band.length > 0) result.push(band);
  return result;
}

/** Interior white-space gaps (at least `min` wide) between the lines' horizontal extents. */
function gaps(lines: readonly Line[], min: number): Interval[] {
  const spans = lines.map((line) => ({ from: line.x0, to: line.x1 })).sort((a, b) => a.from - b.from);
  const result: Interval[] = [];
  let reach = spans[0]?.to ?? 0;
  for (const span of spans.slice(1)) {
    if (span.from - reach >= min) result.push({ from: reach, to: span.from });
    reach = Math.max(reach, span.to);
  }
  return result;
}

/** White space around and between the lines' horizontal extents (unbounded at both ends). */
function free(lines: readonly Line[]): Interval[] {
  const spans = lines.map((line) => ({ from: line.x0, to: line.x1 })).sort((a, b) => a.from - b.from);
  const result: Interval[] = [];
  let reach = -Infinity;
  for (const span of spans) {
    if (span.from > reach) result.push({ from: reach, to: span.from });
    reach = Math.max(reach, span.to);
  }
  result.push({ from: reach, to: Infinity });
  return result;
}

/** The parts of `gutters` that stay white in `space`, at least `min` wide. */
function narrow(gutters: readonly Interval[], space: readonly Interval[], min: number): Interval[] {
  const result: Interval[] = [];
  for (const gutter of gutters) {
    for (const interval of space) {
      const from = Math.max(gutter.from, interval.from);
      const to = Math.min(gutter.to, interval.to);
      if (to - from >= min) result.push({ from, to });
    }
  }
  return result;
}

/** Splits a region at its vertical gutters, when the pieces look like text columns. */
function columns(lines: readonly Line[], bodySize: number): Line[][] | null {
  const gutters = gaps(lines, bodySize * MIN_GUTTER);
  if (gutters.length === 0) return null;
  const result: Line[][] = gutters.map(() => []);
  result.push([]);
  for (const line of lines) {
    let index = gutters.findIndex((gutter) => line.x1 <= gutter.from + 0.5);
    if (index < 0) index = gutters.length;
    result[index]?.push(line);
  }
  // Text columns hold sentences; columns of short cells (a table) are read row by row instead.
  const prose = result.every((column) => {
    const width = maxOf(column, lineX1) - minOf(column, lineX0);
    const words = column.reduce((sum, line) => sum + wordCount(line.text), 0) / Math.max(1, column.length);
    return width >= bodySize * MIN_COLUMN_WIDTH && words >= 3;
  });
  return prose ? result : null;
}

/**
 * Groups consecutive bands that can share a column structure. Once a band shows a gutter, the
 * bands just above it that keep clear of that gutter join it (a column can start higher than its
 * neighbour, beside a figure), and later bands join while they keep clear of it. A band crossing
 * every gutter (a full-width title or figure) starts a new group.
 */
function bandGroups(region: readonly Line[], bodySize: number): Line[][] {
  const min = bodySize * MIN_GUTTER;
  const groups: Line[][] = [];
  let flow: Line[][] = []; // bands without a column structure so far
  let group: Line[] = []; // the current column group, when `gutters` is set
  let gutters: Interval[] | null = null;
  const closeFlow = (): void => {
    if (flow.length > 0) groups.push(flow.flat());
    flow = [];
  };
  for (const band of bands(region)) {
    const own = gaps(band, min);
    if (gutters !== null) {
      const shared = narrow(gutters, free(band), min);
      if (shared.length > 0) {
        gutters = shared;
        group.push(...band);
        continue;
      }
      groups.push(group);
      group = [];
      gutters = null;
    }
    if (own.length === 0) {
      flow.push(band);
      continue;
    }
    // Columns start here: take along the flow bands just above that keep clear of the gutter.
    let shared = own;
    let keep = flow.length;
    while (keep > 0) {
      // Whole gutters only: a line above must not shift the gutter to where no column is.
      const above = flow[keep - 1] as Line[];
      const next = shared.filter((gutter) => !above.some((line) => line.x0 < gutter.to && line.x1 > gutter.from));
      if (next.length === 0) break;
      shared = next;
      keep -= 1;
    }
    const moved = flow.splice(keep).flat();
    closeFlow();
    group = [...moved, ...band];
    gutters = shared;
  }
  if (gutters !== null) groups.push(group);
  closeFlow();
  return groups;
}

/**
 * Lines of table rows. A row is a band of three or more lines. It is left out when the band next to
 * it is made of numbers (the header and rows of a table of figures), or when its cells are three
 * separate columns and the band next to it is such a row too. A single line of three names
 * (authors) is read.
 */
function tableCells(leaf: readonly Line[]): Set<Line> {
  const rows = bands(leaf);
  const numeric = rows.map((band) => band.some((line) => isNumeric(line.text)));
  const separate = rows.map((band) => {
    if (band.length < 3) return false;
    const sorted = [...band].sort((a, b) => a.x0 - b.x0);
    let groups = 1;
    let reach = sorted[0]?.x1 ?? 0;
    for (const line of sorted.slice(1)) {
      if (line.x0 >= reach) groups += 1;
      reach = Math.max(reach, line.x1);
    }
    return groups >= 3;
  });
  const cells = new Set<Line>();
  rows.forEach((band, index) => {
    if (band.length < 3) return;
    const besideNumbers = numeric[index] === true || numeric[index - 1] === true || numeric[index + 1] === true;
    const besideRow = separate[index] === true && (separate[index - 1] === true || separate[index + 1] === true);
    if (besideNumbers || besideRow) for (const line of band) cells.add(line);
  });
  return cells;
}

function topDown(lines: readonly Line[]): Line[] {
  return [...lines].sort((a, b) => {
    const tolerance = Math.min(a.size, b.size) * 0.5;
    return Math.abs(a.y - b.y) > tolerance ? b.y - a.y : a.x0 - b.x0;
  });
}

/** Column segments in reading order, each top to bottom. */
function readingOrder(lines: readonly Line[], bodySize: number, depth = 0): Line[][] {
  if (lines.length <= 1 || depth > 24) return lines.length === 0 ? [] : [topDown(lines)];
  const split = columns(lines, bodySize);
  if (split !== null) return split.flatMap((column) => readingOrder(column, bodySize, depth + 1));
  const groups = bandGroups(lines, bodySize);
  if (groups.length <= 1) return [topDown(lines)];
  return groups.flatMap((group) => readingOrder(group, bodySize, depth + 1));
}

// --- 4: paragraphs -------------------------------------------------------------------------

interface Leaf {
  lines: Line[];
  left: number;
  right: number;
}

function paragraphBreak(
  previous: Line,
  line: Line,
  leaf: Leaf,
  pitch: number,
  bodySize: number,
  previousStartsBlock: boolean,
): boolean {
  const size = Math.max(previous.size, line.size);
  const ratio = size / Math.max(Math.min(previous.size, line.size), 0.01);
  if (ratio > SIZE_CHANGE) return true;
  const drop = previous.y - line.y;
  if (Math.abs(drop) < Math.min(previous.size, line.size) * 0.5) return false; // same baseline
  if (drop < 0 || drop > pitch + size * 0.5) return true;
  // A word hyphenated at the line end ("ResNet-" / "34. Right") always continues.
  if (/\p{L}-$/u.test(previous.text)) return false;
  if (BULLET.test(line.text) || NUMBERED_HEADING.test(line.text)) return true;
  if (ITEM_LABEL.test(line.text) && SENTENCE_END.test(previous.text)) return true;
  const { left, right } = leaf;
  const em = Math.max(bodySize, size);
  const startsNew = /^[\p{Lu}\p{N}"“«¿¡(]/u.test(line.text);
  // A line well short of the column's right edge ends its paragraph: a finished sentence, or a
  // heading-like line taking less than half the width.
  if (startsNew && previous.x1 < right - em * 3) {
    if (SENTENCE_END.test(previous.text) || previous.x1 - previous.x0 < (right - left) * 0.5) return true;
  }
  // First-line indent, or a hanging indent's outdented first line (after an indented continuation
  // line; after an indented first line, the outdent is just the paragraph's second line).
  const indented = line.x0 > previous.x0 + em * 0.8 && line.x0 < left + em * 6;
  // (Indented after a block's first line is a hanging indent's continuation, not a new paragraph.)
  if (startsNew && indented && !previousStartsBlock && SENTENCE_END.test(previous.text)) return true;
  if (!previousStartsBlock && line.x0 < previous.x0 - em * 0.8) return true;
  return false;
}

function joinLines(previous: string, next: string): string {
  if (isHyphenBreak(previous, next)) return previous.slice(0, -1) + next;
  return previous === '' ? next : `${previous} ${next}`;
}

function isHyphenBreak(previous: string, next: string): boolean {
  return /\p{L}-$/u.test(previous) && /^\p{Ll}/u.test(next);
}

// --- 5: block kinds and final order --------------------------------------------------------

function classify(lines: readonly Line[], bodySize: number, page: Box): BlockKind {
  const first = lines[0];
  if (first === undefined) return 'body';
  const text = lines.map((line) => line.text).join(' ');
  if (CAPTION.test(first.text)) return 'caption';
  const size = maxOf(lines, (line) => line.size);
  if (bodySize > 0 && size >= bodySize * HEADING_RATIO && text.length <= HEADING_MAX_CHARS) return 'heading';
  const small = lines.every((line) => line.size <= bodySize * 0.92);
  const low = maxOf(lines, top) < page.y0 + (page.y1 - page.y0) * 0.4;
  if (small && low && (first.marked === true || FOOTNOTE_START.test(first.text))) return 'footnote';
  return 'body';
}

/**
 * The next block carries on the previous one's sentence (cut at the foot of a column): the previous
 * block runs to its column's right edge without finishing a sentence, and the next one starts at
 * its column's left edge in lower case (or after a hyphenated word).
 */
function continues(previous: Block, next: Block, leaves: readonly Leaf[]): boolean {
  if (previous.kind !== 'body' || next.kind !== 'body') return false;
  const last = previous.lines[previous.lines.length - 1];
  const first = next.lines[0];
  const fromLeaf = leaves[previous.leaf];
  const toLeaf = leaves[next.leaf];
  if (last === undefined || first === undefined || fromLeaf === undefined || toLeaf === undefined) return false;
  if (Math.abs(last.size - first.size) > Math.max(last.size, first.size) * 0.15) return false;
  if (SENTENCE_END.test(last.text)) return false;
  const em = Math.max(last.size, first.size);
  if (last.x1 < fromLeaf.right - em * 2 || first.x0 > toLeaf.left + em) return false;
  return /^\p{Ll}/u.test(first.text) || /\p{L}-$/u.test(last.text);
}

function toParagraph(block: Block): LaidOutParagraph | null {
  const text = block.lines.map((line) => line.text).reduce(joinLines, '').trim();
  if (text === '') return null;
  const parts: LayoutPart[] = [];
  let previousText = '';
  for (const line of block.lines) {
    if (parts.length > 0) parts.push(isHyphenBreak(previousText, line.text) ? HYPHEN_BREAK : '\n');
    parts.push(...line.parts);
    previousText = line.text;
  }
  return { text, heading: block.kind === 'heading', parts, ...(isForeignScript(text) ? { foreign: true as const } : {}) };
}

/**
 * More than half of the letters are outside the Latin script, in at least three words (a formula's
 * Greek letters or a lone foreign name don't count).
 */
export function isForeignScript(text: string): boolean {
  const letters = text.match(/\p{L}/gu)?.length ?? 0;
  if (letters === 0) return false;
  const latin = text.match(/\p{Script=Latin}/gu)?.length ?? 0;
  if (latin >= letters / 2) return false;
  const words = text.match(/(?:(?!\p{Script=Latin})\p{L}[\p{M}]*){2,}/gu)?.length ?? 0;
  return words >= 3;
}

function boundsOf(lines: readonly Line[]): Box {
  if (lines.length === 0) return { x0: 0, y0: 0, x1: 1, y1: 1 };
  return { x0: minOf(lines, lineX0), y0: minOf(lines, bottom), x1: maxOf(lines, lineX1), y1: maxOf(lines, top) };
}

/**
 * Running-head candidates: the first and last lines of the page (two at most at each end), when
 * they sit in the edge band, are not larger than the body text (a title repeated on every page is
 * read) and white space clearly separates them from the text they frame.
 */
function edgeLines(lines: readonly Line[], page: Box, height: number, bodySize: number): Set<Line> {
  const result = new Set<Line>();
  const sorted = [...lines].sort((a, b) => top(b) - top(a));
  const pick = (ordered: Line[], inBand: (line: Line) => boolean, gapAfter: (line: Line, next: Line) => number): void => {
    for (let index = 0; index < Math.min(2, ordered.length); index += 1) {
      const line = ordered[index] as Line;
      if (!inBand(line) || line.size > bodySize * 1.05) return;
      const next = ordered[index + 1];
      if (next === undefined || gapAfter(line, next) >= line.size * 1.5) result.add(line);
      else if (!inBand(next)) return;
    }
  };
  pick(sorted, (line) => top(line) > page.y1 - height * EDGE_BAND, (line, next) => bottom(line) - top(next));
  pick([...sorted].reverse(), (line) => bottom(line) < page.y0 + height * EDGE_BAND, (line, next) => bottom(next) - top(line));
  return result;
}

/**
 * Lays out one page: paragraphs in reading order, each with the runs it is made of. A run belongs
 * to at most one paragraph; runs left out of reading are listed in `dropped`.
 */
export function layoutPage(items: readonly unknown[], options: LayoutOptions = {}): PageLayout {
  // Mostly rotated text (a landscape table on a portrait page): the geometry below assumes upright
  // lines, so keep everything and read in the file's own order.
  let upright = 0;
  let rotated = 0;
  for (const item of items) {
    if (!isTextRun(item)) continue;
    if (isUpright(item)) upright += item.str.length;
    else rotated += item.str.length;
  }
  const geometric = upright >= rotated;

  const scan = buildLines(items, (run, inArtifact) => !inArtifact && (!geometric || isUpright(run)));
  const dropped = [...scan.dropped];
  const page = options.page ?? boundsOf(scan.lines);
  const height = Math.max(1, page.y1 - page.y0);

  const edgeSignatures: string[] = [];
  const edges = edgeLines(scan.lines, page, height, bodySizeOf(scan.lines));
  const isEdge = (line: Line): boolean => edges.has(line);
  let lines: Line[] = [];
  for (const line of scan.lines) {
    const edge = isEdge(line);
    const signature = edge ? edgeSignature(line.text) : '';
    if (edge && signature.length >= 2) edgeSignatures.push(signature);
    // Page-number lines and running heads go before grouping, so they never glue onto text. (A bare
    // number elsewhere is a table cell or a figure value: the table and numeric-block rules see it.)
    const inEdgeBand = top(line) > page.y1 - height * EDGE_BAND || bottom(line) < page.y0 + height * EDGE_BAND;
    if ((inEdgeBand && PAGE_NUMBER.test(line.text)) || (edge && options.runningHeads?.has(signature) === true)) {
      dropped.push(...runIndices(line));
    } else {
      lines.push(line);
    }
  }

  const bodySize = bodySizeOf(lines);
  const bodyLines = lines.filter((line) => Math.abs(line.size - bodySize) <= bodySize * 0.1 && wordCount(line.text) >= 6);
  const bodyWidth = median(bodyLines.map((line) => line.x1 - line.x0)) || (page.x1 - page.x0) * 0.4;
  const regions = geometric ? figureRegions(options.graphics ?? [], page) : [];
  if (regions.length > 0) {
    const labels = figureLabels(lines, regions, bodySize, bodyWidth);
    for (const line of labels) dropped.push(...runIndices(line));
    lines = lines.filter((line) => !labels.has(line));
  }

  let leafLines = geometric ? readingOrder(lines, bodySize || 10) : [lines];
  if (geometric) {
    // Table rows: three or more separate cells side by side in one column, on at least two rows in
    // a row. Read as text they are a list of numbers and fragments, so they are left out (the
    // table's caption is still read).
    leafLines = leafLines
      .map((leaf) => {
        const cells = tableCells(leaf);
        for (const line of cells) dropped.push(...runIndices(line));
        return cells.size === 0 ? leaf : leaf.filter((line) => !cells.has(line));
      })
      .filter((leaf) => leaf.length > 0);
  }
  const leaves: Leaf[] = leafLines.map((leaf) => ({ lines: leaf, left: minOf(leaf, lineX0), right: maxOf(leaf, lineX1) }));
  const drops: number[] = [];
  for (const { lines: leaf } of leaves) {
    for (let index = 1; index < leaf.length; index += 1) {
      const previous = leaf[index - 1] as Line;
      const line = leaf[index] as Line;
      const drop = previous.y - line.y;
      if (drop > Math.min(previous.size, line.size) * 0.8 && drop < Math.max(previous.size, line.size) * 3) drops.push(drop);
    }
  }
  const pitch = median(drops) || (bodySize || 10) * 1.2;

  const blocks: Block[] = [];
  leaves.forEach((leaf, leafIndex) => {
    let current: Line[] = [];
    leaf.lines.forEach((line, index) => {
      const previous = leaf.lines[index - 1];
      if (previous !== undefined && current.length > 0 && paragraphBreak(previous, line, leaf, pitch, bodySize || 10, current.length === 1)) {
        blocks.push({ lines: current, kind: 'body', leaf: leafIndex });
        current = [];
      }
      current.push(line);
    });
    if (current.length > 0) blocks.push({ lines: current, kind: 'body', leaf: leafIndex });
  });
  for (const block of blocks) block.kind = classify(block.lines, bodySize, page);
  // Blocks made only of numbers and symbols (table remnants, axis values) are not read.
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const block = blocks[index] as Block;
    // (A sentence that happens to be full of figures ends like one, so it is kept.) A table's one
    // or two header lines ("method error (%)") go with its rows.
    const numeric = block.lines.filter((line) => isNumeric(line.text) && !SENTENCE_END.test(line.text)).length;
    const others = block.lines.filter((line) => !isNumeric(line.text));
    const headed = numeric >= 2 && others.length <= Math.min(2, numeric) && others.every((line) => wordCount(line.text) <= 8 && !SENTENCE_END.test(line.text));
    if (block.kind !== 'caption' && (numeric >= block.lines.length * 0.7 || headed)) {
      for (const line of block.lines) dropped.push(...runIndices(line));
      blocks.splice(index, 1);
    }
  }

  // Final order: captions wait for the interrupted sentence to finish, footnotes go last, and a
  // paragraph cut at the bottom of a column continues at the top of the next one.
  const ordered: Block[] = [];
  const captions: Block[] = [];
  const footnotes: Block[] = [];
  for (const block of blocks) {
    if (block.kind === 'caption') {
      captions.push(block);
      continue;
    }
    if (block.kind === 'footnote') {
      footnotes.push(block);
      continue;
    }
    const previous = ordered[ordered.length - 1];
    if (previous !== undefined && continues(previous, block, leaves)) {
      previous.lines.push(...block.lines);
      continue;
    }
    // The page opens mid-sentence (continued from the previous page): finish it before captions.
    if (previous === undefined && block.kind === 'body' && /^\p{Ll}/u.test(block.lines[0]?.text ?? '')) {
      ordered.push(block);
      continue;
    }
    ordered.push(...captions.splice(0));
    ordered.push(block);
  }
  ordered.push(...captions, ...footnotes);

  const paragraphs: LaidOutParagraph[] = [];
  for (const block of ordered) {
    const paragraph = toParagraph(block);
    if (paragraph !== null) paragraphs.push(paragraph);
  }
  return { paragraphs, dropped, edgeSignatures };
}

/**
 * Signatures of running heads and feet: edge lines that recur on at least three pages and a
 * quarter of the document (alternating left/right heads each cover half), half of it for
 * documents of eight pages or fewer.
 */
export function runningHeadSignatures(pages: readonly (readonly string[])[]): Set<string> {
  const counts = new Map<string, number>();
  for (const signatures of pages) {
    for (const signature of new Set(signatures)) counts.set(signature, (counts.get(signature) ?? 0) + 1);
  }
  // Short documents need more evidence: a 6-page handout's "Lesson 3" on three pages is content.
  const needed = Math.max(3, Math.ceil(pages.length * (pages.length <= 8 ? 0.5 : 0.25)));
  return new Set([...counts].filter(([, count]) => count >= needed).map(([signature]) => signature));
}

/** Text-only view of `layoutPage` (used by tests and diagnostics). */
export function paragraphsFromTextContent(items: readonly unknown[], options: LayoutOptions = {}): PdfParagraph[] {
  return layoutPage(items, options).paragraphs.map(({ text, heading }) => ({ text, heading }));
}
