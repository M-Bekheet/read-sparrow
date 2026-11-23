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

interface Line {
  text: string;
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

  for (const item of items) {
    if (!isTextRun(item)) continue; // marked-content markers
    const x = item.transform[4] ?? 0;
    const y = item.transform[5] ?? 0;
    const size = glyphSize(item);
    const text = item.str;

    const newBaseline = current !== null && Math.abs(y - current.y) > Math.max(current.size, size) * 0.5;
    if (current === null || breakNext || newBaseline) {
      if (current !== null) lines.push(current);
      current = { text: '', x, y, size };
      lastEnd = x;
    }
    if (text.length > 0) {
      // Runs often arrive without the space between words; infer it from the horizontal gap.
      const gap = x - lastEnd;
      if (current.text.length > 0 && !/\s$/.test(current.text) && !/^\s/.test(text) && gap > size * 0.2) {
        current.text += ' ';
      }
      current.text += text;
      current.size = Math.max(current.size, size);
      lastEnd = x + item.width;
    }
    breakNext = item.hasEOL;
  }
  if (current !== null) lines.push(current);
  return lines.map((line) => ({ ...line, text: line.text.replace(/\s+/g, ' ').trim() }));
}

function joinLines(previous: string, next: string): string {
  if (/\p{L}-$/u.test(previous) && /^\p{Ll}/u.test(next)) return previous.slice(0, -1) + next;
  return `${previous} ${next}`;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

export function paragraphsFromTextContent(items: readonly unknown[]): PdfParagraph[] {
  // Page-number lines go before grouping, so a footer never glues onto the next line.
  const lines = buildLines(items).filter((line) => !PAGE_NUMBER.test(line.text));
  const bodySize = median(lines.filter((line) => line.text.length > 0).map((line) => line.size));

  const groups: Line[][] = [];
  let group: Line[] = [];
  let previous: Line | null = null;
  for (const line of lines) {
    if (line.text.length === 0) {
      if (group.length > 0) groups.push(group);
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

  const paragraphs: PdfParagraph[] = [];
  for (const lines of groups) {
    const text = lines.map((line) => line.text).reduce(joinLines).trim();
    if (text.length === 0) continue;
    const size = Math.max(...lines.map((line) => line.size));
    const heading = bodySize > 0 && size >= bodySize * HEADING_RATIO && text.length <= HEADING_MAX_CHARS;
    paragraphs.push({ text, heading });
  }
  return paragraphs;
}
