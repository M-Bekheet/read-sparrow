/**
 * Turns one PDF page's positioned text runs (pdf.js `getTextContent()` items) into readable
 * paragraphs. Pure, so the heuristics are unit-tested without pdf.js.
 *
 * PDF text has no paragraphs, only glyph runs at coordinates (y grows upwards). The rules:
 *   - a new line starts after `hasEOL` or when the baseline moves by more than half a glyph;
 *   - a new paragraph starts at a blank line, a vertical gap clearly larger than normal leading,
 *     a jump back up the page (next column), or a change of font size (headings);
 *   - lines in a paragraph are joined with a space, and "exam-\nple" is de-hyphenated when the
 *     next line starts in lower case;
 *   - bare page numbers ("12", "Page 3 of 10", "Página 3") are dropped.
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
 * One piece of a laid-out paragraph: the index of a text run (its position among the page's text
 * runs, which is also its index in pdf.js `TextLayer.textDivs`), or a separator to put between
 * runs: ' ' between words on one line, '\n' at a line break.
 */
export type LayoutPart = number | ' ' | '\n' | typeof HYPHEN_BREAK;

/**
 * Separator after a line that ends in a hyphenated word ("exam-" / "ple"): a soft hyphen and a line
 * break. The content script's normalizer joins "-" + this marker + a word without a space.
 */
export const HYPHEN_BREAK = '\u00ad\n';

export interface LaidOutParagraph extends PdfParagraph {
  parts: LayoutPart[];
}

export interface PageLayout {
  paragraphs: LaidOutParagraph[];
  /** Runs left out of reading (page numbers), still drawn and selectable on the page. */
  dropped: number[];
}

interface Line {
  text: string;
  parts: LayoutPart[];
  x: number;
  y: number;
  size: number;
}

/** A gap larger than this many glyph heights between baselines ends a paragraph. */
const PARAGRAPH_GAP = 1.6;
/** Font sizes differing by more than this ratio belong to different paragraphs. */
const SIZE_CHANGE = 1.2;
const HEADING_RATIO = 1.25;
const HEADING_MAX_CHARS = 140;

const PAGE_NUMBER = /^(?:(?:page|p\.|página|pág\.?)\s*)?\d{1,4}(?:\s*(?:of|de|\/)\s*\d{1,4})?$/i;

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

function buildLines(items: readonly unknown[]): Line[] {
  const lines: Line[] = [];
  let current: Line | null = null;
  let lastEnd = 0;
  let breakNext = false;
  let runIndex = -1;

  for (const item of items) {
    if (!isTextRun(item)) continue; // marked-content markers
    runIndex += 1;
    if (item.str === '') {
      // Empty runs only mark line ends (Chrome's PDF writer starts every line with one); as a line
      // of their own they would look like a blank line and split the paragraph.
      breakNext = breakNext || item.hasEOL;
      continue;
    }
    const x = item.transform[4] ?? 0;
    const y = item.transform[5] ?? 0;
    const size = glyphSize(item);
    const text = item.str;

    const newBaseline = current !== null && Math.abs(y - current.y) > Math.max(current.size, size) * 0.5;
    if (current === null || breakNext || newBaseline) {
      if (current !== null) lines.push(current);
      current = { text: '', parts: [], x, y, size };
      lastEnd = x;
    }
    if (text.length > 0) {
      // Runs often arrive without the space between words; infer it from the horizontal gap.
      const gap = x - lastEnd;
      if (current.text.length > 0 && !/\s$/.test(current.text) && !/^\s/.test(text) && gap > size * 0.2) {
        current.text += ' ';
        current.parts.push(' ');
      }
      current.text += text;
      current.parts.push(runIndex);
      current.size = Math.max(current.size, size);
      lastEnd = x + item.width;
    }
    breakNext = item.hasEOL;
  }
  if (current !== null) lines.push(current);
  return lines.map((line) => ({ ...line, text: line.text.replace(/\s+/g, ' ').trim() }));
}

function isHyphenBreak(previous: string, next: string): boolean {
  return /\p{L}-$/u.test(previous) && /^\p{Ll}/u.test(next);
}

function joinLines(previous: string, next: string): string {
  if (isHyphenBreak(previous, next)) return previous.slice(0, -1) + next;
  return previous === '' ? next : `${previous} ${next}`;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

/**
 * Lays out one page: paragraphs in reading order, each with the runs it is made of. A run belongs
 * to at most one paragraph; runs of dropped lines are listed in `dropped`.
 */
export function layoutPage(items: readonly unknown[]): PageLayout {
  const all = buildLines(items);
  const dropped: number[] = [];
  // Page-number lines go before grouping, so a footer never glues onto the next line.
  const lines: Line[] = [];
  for (const line of all) {
    if (PAGE_NUMBER.test(line.text)) {
      for (const part of line.parts) if (typeof part === 'number') dropped.push(part);
    } else {
      lines.push(line);
    }
  }
  const bodySize = median(lines.filter((line) => line.text.length > 0).map((line) => line.size));

  const groups: Line[][] = [];
  let group: Line[] = [];
  let previous: Line | null = null;
  for (const line of lines) {
    if (line.text.length === 0) {
      // Whitespace-only runs: keep them with the paragraph before (they are still on the page).
      if (group.length > 0) {
        group.push(line);
        groups.push(group);
      } else {
        for (const part of line.parts) if (typeof part === 'number') dropped.push(part);
      }
      group = [];
      previous = null;
      continue;
    }
    if (previous !== null) {
      const drop = previous.y - line.y;
      const size = Math.max(previous.size, line.size);
      const ratio = Math.max(previous.size, line.size) / Math.max(Math.min(previous.size, line.size), 0.01);
      const breaks = drop > size * PARAGRAPH_GAP || drop < -size || ratio > SIZE_CHANGE;
      if (breaks && group.length > 0) {
        groups.push(group);
        group = [];
      }
    }
    group.push(line);
    previous = line;
  }
  if (group.length > 0) groups.push(group);

  const paragraphs: LaidOutParagraph[] = [];
  for (const lines of groups) {
    const textLines = lines.filter((line) => line.text.length > 0);
    const text = textLines.map((line) => line.text).reduce(joinLines, '').trim();
    const parts: LayoutPart[] = [];
    let previousText = '';
    for (const line of lines) {
      if (parts.length > 0 && line.parts.length > 0) {
        parts.push(isHyphenBreak(previousText, line.text) ? HYPHEN_BREAK : '\n');
      }
      parts.push(...line.parts);
      if (line.text.length > 0) previousText = line.text;
    }
    if (text.length === 0) {
      for (const part of parts) if (typeof part === 'number') dropped.push(part);
      continue;
    }
    const size = Math.max(...textLines.map((line) => line.size));
    const heading = bodySize > 0 && size >= bodySize * HEADING_RATIO && text.length <= HEADING_MAX_CHARS;
    paragraphs.push({ text, heading, parts });
  }
  return { paragraphs, dropped };
}

/** Text-only view of `layoutPage` (used by tests and diagnostics). */
export function paragraphsFromTextContent(items: readonly unknown[]): PdfParagraph[] {
  return layoutPage(items).paragraphs.map(({ text, heading }) => ({ text, heading }));
}
