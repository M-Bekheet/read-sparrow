/**
 * Text normalization with an exact mapping back to live DOM positions (EX-3, PB-9).
 *
 * Rules, in order:
 *   - soft hyphens (U+00AD), including soft hyphens at a line break, are removed,
 *   - other zero-width characters are removed,
 *   - a hard hyphen at a line break is kept unless the joined form appears elsewhere on the page
 *     and the continuation starts lowercase (`hyphen-\nated` -> `hyphenated`, but
 *     `well-\nknown` -> `well-known`); a hard hyphen followed by a soft hyphen and a line break
 *     (the PDF reader's marker for a layout-decided hyphenation) always joins,
 *   - the slices are read as one string, so these rules apply across text nodes,
 *   - every whitespace run collapses to one space,
 *   - leading/trailing whitespace is trimmed.
 *
 * Numbers, abbreviations and URLs are deliberately NOT expanded here: the engine normalizes each
 * sentence for speech and reports word offsets relative to the sentence text we send it.
 */

import type { TextSegment } from './types';

/** A clipped piece of a live text node. `end` is exclusive. */
export interface NodeSlice {
  node: Text;
  start: number;
  end: number;
}

export interface NormalizedText {
  text: string;
  segments: TextSegment[];
}

export interface NormalizeOptions {
  /**
   * Lowercased words that occur elsewhere on the page. A hard hyphen across a line break is only
   * removed when the joined form is in this set; otherwise the hyphen is kept ("well-known").
   */
  wordSet?: ReadonlySet<string>;
}

const SOFT_HYPHEN = 0x00ad;
const INVISIBLE_CHARS = new Set([0x00ad, 0x200b, 0x200c, 0x200d, 0x2060, 0xfeff]);
const WORD_CHAR = /[\p{L}\p{N}]/u;
const WHITESPACE_CHAR = /\s/;
const WORD_TOKEN_RE = /[\p{L}\p{M}]+(?:[-'’][\p{L}\p{M}]+)*/gu;
const INVISIBLE_RE = /\u00ad|\u200b|\u200c|\u200d|\u2060|\ufeff/g;
/** Sticky: the word starting at `lastIndex` (no copy of the rest of the block per hyphen). */
const RIGHT_WORD_RE = /[\p{L}\p{M}]+/uy;
const MARKED_HYPHEN_BREAK_RE = /(?<=[\p{L}\p{N}])-[ \t]*\u00ad\s*(?=[\p{L}\p{N}])/gu;
const SOFT_HYPHEN_BREAK_RE = /\u00ad\r?\n[ \t]*(?=[\p{L}\p{N}])/gu;
const HYPHEN_BREAK_RE = /([\p{L}\p{M}]{2,})-\r?\n[ \t]*(?=([\p{L}\p{M}]+))/gu;
const KEEP_HYPHEN_BREAK_RE = /-\r?\n[ \t]*(?=[\p{L}\p{N}])/gu;

function isWordChar(char: string | undefined): boolean {
  return char !== undefined && char.length > 0 && WORD_CHAR.test(char);
}

function isWhitespace(char: string): boolean {
  return WHITESPACE_CHAR.test(char);
}

/**
 * Collects lowercased word forms from page text. Used to decide whether `hyphen-\nated` is a
 * line-broken `hyphenated` (the joined form appears elsewhere) or an explicit compound.
 */
export function collectWordSet(input: string): Set<string> {
  const words = new Set<string>();
  const cleaned = input.replace(INVISIBLE_RE, '');
  for (const match of cleaned.matchAll(WORD_TOKEN_RE)) {
    words.add(match[0].toLocaleLowerCase('en'));
  }
  return words;
}

/**
 * Builds normalized text from clipped live text nodes, keeping a 1:1 mapping for every emitted
 * character. Adjacent characters from the same node are coalesced into one segment.
 */
export function normalizeSlices(
  slices: readonly NodeSlice[],
  options: NormalizeOptions = {},
): NormalizedText {
  let text = '';
  const sources: { node: Text; offset: number }[] = [];
  const wordSet = options.wordSet;

  const push = (char: string, node: Text, offset: number): void => {
    text += char;
    sources.push({ node, offset });
  };

  // The slices are read as one string, so a line break or hyphenation that spans text nodes
  // ("exam-" | "\n" | "ple", as in the PDF reader's text layer) is handled like one in a node.
  let raw = '';
  const nodes: Text[] = [];
  const offsets: number[] = [];
  for (const slice of slices) {
    const start = Math.max(0, slice.start);
    const end = Math.min(slice.node.data.length, slice.end);
    if (end <= start) continue;
    raw += slice.node.data.slice(start, end);
    for (let offset = start; offset < end; offset += 1) {
      nodes.push(slice.node);
      offsets.push(offset);
    }
  }
  const end = raw.length;
  const emit = (char: string, at: number): void => push(char, nodes[at] as Text, offsets[at] as number);
  let index = 0;

  while (index < end) {
    const char = raw[index];
    if (char === undefined) break;

    if (char.charCodeAt(0) === SOFT_HYPHEN) {
      // A soft hyphen at a source line break joins the two parts without a space.
      let probe = index + 1;
      if (raw[probe] === '\r') probe += 1;
      if (raw[probe] === '\n') {
        probe += 1;
        while (probe < end && (raw[probe] === ' ' || raw[probe] === '\t')) probe += 1;
        if (probe < end && isWordChar(raw[probe])) {
          index = probe;
          continue;
        }
      }
      index += 1;
      continue;
    }

    if (INVISIBLE_CHARS.has(char.charCodeAt(0))) {
      index += 1;
      continue;
    }

    if (char === '-' && isWordChar(text[text.length - 1])) {
      let probe = index + 1;
      // "-" + soft hyphen + line break: the PDF reader's layout already decided this is a word
      // broken at the end of a line (src/pdf/layout.ts), so join without consulting the word set.
      while (probe < end && (raw[probe] === ' ' || raw[probe] === '\t')) probe += 1;
      if (raw[probe] === '\u00ad') {
        probe += 1;
        while (probe < end && isWhitespace(raw[probe] as string)) probe += 1;
        if (probe < end && isWordChar(raw[probe])) {
          index = probe;
          continue;
        }
      }
      // Not the marker: the ordinary rule below sees the hyphen exactly as before.
      probe = index + 1;
      if (raw[probe] === '\r') probe += 1;
      if (raw[probe] === '\n') {
        probe += 1;
        while (probe < end && (raw[probe] === ' ' || raw[probe] === '\t')) probe += 1;
        if (probe < end && isWordChar(raw[probe])) {
          const left = /([\p{L}\p{M}]+)$/u.exec(text)?.[1] ?? '';
          RIGHT_WORD_RE.lastIndex = probe;
          const right = RIGHT_WORD_RE.exec(raw)?.[0] ?? '';
          const startsLower = right.length > 0 && /^\p{Ll}/u.test(right);
          const joined = `${left}${right}`.toLocaleLowerCase('en');
          const rejoin =
            left.length >= 2 &&
            startsLower &&
            wordSet !== undefined &&
            wordSet.has(joined);
          if (rejoin) {
            // Drop the hyphen and the line break: "hyphen-\nated" -> "hyphenated".
            index = probe;
            continue;
          }
          // Explicit compound: keep the hyphen, remove only the line break.
          emit('-', index);
          index = probe;
          continue;
        }
      }
    }

    if (isWhitespace(char)) {
      if (text.length > 0 && text[text.length - 1] !== ' ') emit(' ', index);
      index += 1;
      while (index < end) {
        const next = raw[index];
        if (next === undefined || !isWhitespace(next)) break;
        index += 1;
      }
      continue;
    }

    emit(char, index);
    index += 1;
  }

  if (text.endsWith(' ')) {
    text = text.slice(0, -1);
    sources.pop();
  }

  const segments: TextSegment[] = [];
  for (let index = 0; index < text.length; index += 1) {
    const source = sources[index];
    if (source === undefined) continue;
    const last = segments[segments.length - 1];
    if (
      last !== undefined &&
      last.node === source.node &&
      last.nodeStart + last.length === source.offset &&
      last.textStart + last.length === index
    ) {
      last.length += 1;
    } else {
      segments.push({
        textStart: index,
        nodeStart: source.offset,
        length: 1,
        node: source.node,
      });
    }
  }

  return { text, segments };
}

/**
 * Normalizes a plain string with the same rules as `normalizeSlices`. Used for tests, for comparing
 * a DOM range's text with a sentence, and for title matching.
 *
 * Without a `wordSet`, a hard hyphen across a line break is kept ("well-known"); soft hyphens are
 * always removed. Pass the page's `collectWordSet(...)` to reproduce extraction's dehyphenation.
 */
export function normalizePlainText(input: string, options: NormalizeOptions = {}): string {
  const wordSet = options.wordSet;
  return input
    .replace(MARKED_HYPHEN_BREAK_RE, '')
    .replace(SOFT_HYPHEN_BREAK_RE, '')
    .replace(INVISIBLE_RE, '')
    .replace(HYPHEN_BREAK_RE, (_match: string, left: string, right: string) => {
      const joined = `${left}${right}`.toLocaleLowerCase('en');
      if (/^\p{Ll}/u.test(right) && wordSet !== undefined && wordSet.has(joined)) return left;
      return `${left}-`;
    })
    .replace(KEEP_HYPHEN_BREAK_RE, '-')
    .replace(/\s+/gu, ' ')
    .trim();
}

/** Counts whitespace-delimited words in already-normalized text. */
export function countWords(text: string): number {
  const matches = text.match(/[^\s]+/gu);
  return matches === null ? 0 : matches.length;
}
