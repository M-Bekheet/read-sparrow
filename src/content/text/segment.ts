/**
 * Sentence segmentation with prosody-sized chunks (EX-4).
 *
 * `Intl.Segmenter` does the bulk of the work; this module repairs its common false splits
 * (abbreviations, initials, decimals), merges very short sentences with a neighbour in the same
 * block, and splits very long ones at punctuation or, failing that, at a space.
 */

import type { Lang } from '../../shared/languages';

export interface SentenceSlice {
  /** Start offset in the block's normalized text. */
  start: number;
  /** End offset (exclusive) in the block's normalized text. */
  end: number;
  text: string;
}

export const MIN_SENTENCE_CHARS = 25;
export const SOFT_MAX_SENTENCE_CHARS = 280;
export const HARD_MAX_SENTENCE_CHARS = 380;

/** How much text to keep before a split point when looking for punctuation. */
const MIN_PART_CHARS = 40;

const ABBREVIATIONS = new Set([
  'mr',
  'mrs',
  'ms',
  'dr',
  'dra',
  'prof',
  'sr',
  'sra',
  'srta',
  'jr',
  'vs',
  'etc',
  'eg',
  'ie',
  'al',
  'approx',
  'aprox',
  'fig',
  'figs',
  'vol',
  'vols',
  'ch',
  'chap',
  'p',
  'pp',
  'ud',
  'uds',
  'av',
  'ave',
  'blvd',
  'rd',
  'ej',
  'e.g',
  'i.e',
  'p.ej',
]);

interface Span {
  start: number;
  end: number;
}

const segmenterCache = new Map<string, Intl.Segmenter>();

function getSegmenter(locale: string): Intl.Segmenter | null {
  if (typeof Intl.Segmenter !== 'function') return null;
  const cached = segmenterCache.get(locale);
  if (cached !== undefined) return cached;
  const segmenter = new Intl.Segmenter(locale, { granularity: 'sentence' });
  segmenterCache.set(locale, segmenter);
  return segmenter;
}

function isWhitespace(char: string | undefined): boolean {
  return char !== undefined && /\s/u.test(char);
}

function trimBounds(text: string, start: number, end: number): Span | null {
  let from = start;
  let to = end;
  while (from < to && isWhitespace(text[from])) from += 1;
  while (to > from && isWhitespace(text[to - 1])) to -= 1;
  return to > from ? { start: from, end: to } : null;
}

function rawSegments(text: string, lang: Lang): Span[] {
  const segmenter = getSegmenter(lang);
  const spans: Span[] = [];
  if (segmenter !== null) {
    for (const part of segmenter.segment(text)) {
      const trimmed = trimBounds(text, part.index, part.index + part.segment.length);
      if (trimmed !== null) spans.push(trimmed);
    }
    return spans;
  }

  // Extremely defensive fallback: Chrome 124 always has Intl.Segmenter.
  const pattern = /[^.!?…]+[.!?…]+(?:["'”’)\]]+)?\s*|[^.!?…]+$/gu;
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0;
    const trimmed = trimBounds(text, index, index + match[0].length);
    if (trimmed !== null) spans.push(trimmed);
  }
  return spans;
}

function endsWithAbbreviation(pieceText: string): boolean {
  const trimmed = pieceText.trimEnd();
  if (!trimmed.endsWith('.')) return false;
  const match = /(?:^|[\s"'“”‘’(¿¡])([\p{L}.]{1,12})\.$/u.exec(trimmed);
  if (match === null) return false;
  const token = match[1];
  if (token === undefined) return false;

  const lowered = token.toLowerCase();
  if (ABBREVIATIONS.has(lowered)) return true;
  // A lone capital letter is an initial (J. R. R. Tolkien).
  if (/^\p{Lu}$/u.test(token)) return true;
  return false;
}

function shouldMergeWithNext(text: string, current: Span, next: Span): boolean {
  const currentText = text.slice(current.start, current.end);
  const nextText = text.slice(next.start, next.end);

  // A sentence never starts lowercase unless segmentation was wrong.
  if (/^\p{Ll}/u.test(nextText)) return true;

  // Decimal split into "3." + "14".
  if (/\d\.$/u.test(currentText) && /^\d/u.test(nextText)) return true;

  return endsWithAbbreviation(currentText);
}

function mergePieces(spans: readonly Span[], text: string): Span[] {
  const merged: Span[] = [];
  for (const span of spans) {
    const last = merged[merged.length - 1];
    if (last !== undefined && shouldMergeWithNext(text, last, span)) {
      last.end = span.end;
    } else {
      merged.push({ start: span.start, end: span.end });
    }
  }
  return merged;
}

/** Merges a sentence shorter than `MIN_SENTENCE_CHARS` with the next (or previous) one. */
function mergeShortPieces(spans: Span[]): Span[] {
  const result = spans.map((span) => ({ start: span.start, end: span.end }));
  while (result.length > 1) {
    const index = result.findIndex((span) => span.end - span.start < MIN_SENTENCE_CHARS);
    if (index === -1) break;
    if (index < result.length - 1) {
      const current = result[index];
      const next = result[index + 1];
      if (current === undefined || next === undefined) break;
      current.end = next.end;
      result.splice(index + 1, 1);
    } else {
      const current = result[index];
      const previous = result[index - 1];
      if (current === undefined || previous === undefined) break;
      previous.end = current.end;
      result.splice(index, 1);
    }
  }
  return result;
}

const PUNCTUATION_BOUNDARY = new Set([';', ':', ',', '—', '–']);
const CLOSING_PUNCTUATION = /["'”’)\]]/u;

function splitIndex(text: string, start: number, end: number): number {
  const softLimit = Math.min(start + SOFT_MAX_SENTENCE_CHARS, end);
  const hardLimit = Math.min(start + HARD_MAX_SENTENCE_CHARS, end);
  const earliest = start + MIN_PART_CHARS;

  for (let index = softLimit - 1; index >= earliest; index -= 1) {
    const char = text[index];
    if (char === undefined || !PUNCTUATION_BOUNDARY.has(char)) continue;
    // Don't split the thousands separator in "12,000".
    if (char === ',' && /\d/u.test(text[index + 1] ?? '')) continue;
    let cut = index + 1;
    while (cut < end && CLOSING_PUNCTUATION.test(text[cut] ?? '')) cut += 1;
    return cut;
  }

  for (let index = hardLimit - 1; index >= earliest; index -= 1) {
    if (text[index] === ' ') return index;
  }

  return hardLimit;
}

/** Rejoins an orphan tail created by hard splitting, when it fits under the hard maximum. */
function mergeTinyTail(spans: Span[]): Span[] {
  if (spans.length < 2) return spans;
  const last = spans[spans.length - 1];
  const previous = spans[spans.length - 2];
  if (last === undefined || previous === undefined) return spans;
  const lastLength = last.end - last.start;
  const previousLength = previous.end - previous.start;
  if (lastLength < MIN_SENTENCE_CHARS && previousLength + 1 + lastLength <= HARD_MAX_SENTENCE_CHARS) {
    previous.end = last.end;
    spans.pop();
  }
  return spans;
}

function splitLongPieces(spans: readonly Span[], text: string): Span[] {
  const result: Span[] = [];
  for (const span of spans) {
    if (span.end - span.start <= SOFT_MAX_SENTENCE_CHARS) {
      result.push({ start: span.start, end: span.end });
      continue;
    }

    let cursor = span.start;
    while (span.end - cursor > SOFT_MAX_SENTENCE_CHARS) {
      const cut = splitIndex(text, cursor, span.end);
      if (cut <= cursor) break;
      const head = trimBounds(text, cursor, cut);
      if (head !== null) result.push(head);
      cursor = cut;
      while (cursor < span.end && isWhitespace(text[cursor])) cursor += 1;
    }

    const tail = trimBounds(text, cursor, span.end);
    if (tail !== null) result.push(tail);
  }
  return result;
}

/**
 * Splits a block's normalized text into sentence slices. All returned offsets are relative to
 * `text`; `text.slice(start, end)` equals each sentence's `text`.
 */
export function segmentSentences(text: string, lang: Lang): SentenceSlice[] {
  if (text.trim().length === 0) return [];
  const raw = rawSegments(text, lang);
  const merged = mergePieces(raw, text);
  const shortMerged = mergeShortPieces(merged);
  const folded = mergeTinyTail(splitLongPieces(shortMerged, text));

  return folded.map((span) => ({
    start: span.start,
    end: span.end,
    text: text.slice(span.start, span.end),
  }));
}
