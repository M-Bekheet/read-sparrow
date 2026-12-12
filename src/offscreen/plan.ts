/**
 * Pure playback arithmetic: sentence gaps, seek windows, word timing lookup and paragraph
 * navigation. Every function here is deterministic and DOM-free so the controller's trickiest
 * rules (PB-5 silence, SK-2 seek offsets, NV-2 two-second rule) are unit-testable.
 */

import type { SessionSentence } from '../shared/messages';
import type { WordTiming } from '../engine/types';

/** Natural pause inserted after headings and between blocks (PB-5). */
export const BLOCK_GAP_SECONDS = 0.3;
/** A Previous press within this many seconds of the current sentence start goes to the block above (NV-2). */
export const PREVIOUS_BLOCK_WINDOW_SECONDS = 2;

const SPACE = /[\s\u00a0\u200b]/;
const EDGE_PUNCTUATION = /["'“”‘’«»()[\]{}<>.,;:!?¡¿—–-]/;

function clampInteger(value: number, low: number, high: number): number {
  if (!Number.isFinite(value)) return low;
  return Math.min(high, Math.max(low, Math.round(value)));
}

export function clamp(value: number, low: number, high: number): number {
  if (!Number.isFinite(value)) return low;
  return Math.min(high, Math.max(low, value));
}

/**
 * Silence after `sentence`, in seconds (PB-5): after headings and whenever the next sentence starts
 * a different block (paragraph, list item, quote, caption, cell).
 */
export function blockGap(
  sentence: SessionSentence | undefined,
  next: SessionSentence | undefined,
  gap: number = BLOCK_GAP_SECONDS,
): number {
  if (sentence === undefined) return 0;
  if (sentence.kind === 'heading') return gap;
  if (next === undefined) return 0;
  return sentence.blockId !== next.blockId ? gap : 0;
}

export interface SeekWindow {
  /** Character offset in the sentence where the synthesized remainder starts. */
  start: number;
  /** The remainder handed to the engine. */
  text: string;
}

/**
 * The remainder of a sentence from the start of the word at `charOffset` (SK-2). Leading
 * whitespace and edge punctuation are skipped so the engine never starts the audio with a pause,
 * and the caller offsets the returned word spans by `start`.
 */
export function seekWindow(text: string, charOffset: number): SeekWindow {
  if (text.length === 0) return { start: 0, text: '' };
  let at = clampInteger(charOffset, 0, text.length - 1);
  while (at < text.length && SPACE.test(text[at] ?? '')) at += 1;
  if (at >= text.length) {
    // Offset in trailing whitespace: use the last word instead of reading nothing.
    at = text.length - 1;
    while (at > 0 && SPACE.test(text[at] ?? '')) at -= 1;
  }
  let start = at;
  while (start > 0 && !SPACE.test(text[start - 1] ?? '')) start -= 1;
  while (start < at && EDGE_PUNCTUATION.test(text[start] ?? '')) start += 1;
  return { start, text: text.slice(start) };
}

/** Shifts character spans into full-sentence coordinates (seek remainder → whole sentence). */
export function rebaseWords(words: readonly WordTiming[], offset: number): WordTiming[] {
  if (offset === 0) return words.map((word) => ({ ...word }));
  return words.map((word) => ({
    start: word.start,
    end: word.end,
    charStart: word.charStart + offset,
    charEnd: word.charEnd + offset,
  }));
}

/**
 * True when the engine's word timings can be trusted: non-empty, monotonic, non-zero and inside
 * the synthesized text. Otherwise the UI uses the estimated mode (HL-2).
 */
export function areValidWordTimings(
  words: readonly WordTiming[] | undefined,
  textLength: number,
): words is readonly WordTiming[] {
  if (words === undefined || words.length === 0) return false;
  let previousEnd = 0;
  for (const word of words) {
    if (!Number.isFinite(word.start) || !Number.isFinite(word.end)) return false;
    if (!(word.end > word.start)) return false;
    if (word.start < previousEnd - 1e-6) return false;
    if (!Number.isInteger(word.charStart) || !Number.isInteger(word.charEnd)) return false;
    if (word.charStart < 0 || word.charEnd <= word.charStart) return false;
    if (word.charEnd > textLength) return false;
    previousEnd = word.end;
  }
  return true;
}

/** Last word whose start is at or before `time`. Pure so timing behaviour is testable. */
export function wordIndexAtTime(words: readonly WordTiming[], time: number): number | null {
  if (words.length === 0) return null;
  const first = words[0];
  if (first === undefined || time < first.start) return null;
  let low = 0;
  let high = words.length - 1;
  let found = 0;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const word = words[middle];
    if (word === undefined) break;
    if (word.start <= time) {
      found = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return found;
}

/**
 * First sentence of the block after `index`, or null when `index` is in the last block (NV-1,
 * NV-4: Next on the last block finishes the session).
 */
export function nextBlockStart(
  sentences: readonly SessionSentence[],
  index: number,
): number | null {
  const current = sentences[index];
  if (current === undefined) return null;
  for (let next = index + 1; next < sentences.length; next += 1) {
    if (sentences[next]?.blockId !== current.blockId) return next;
  }
  return null;
}

/** First sentence index of the block containing `index`. */
export function blockStartIndex(sentences: readonly SessionSentence[], index: number): number {
  const current = sentences[index];
  if (current === undefined) return 0;
  let start = index;
  while (start > 0 && sentences[start - 1]?.blockId === current.blockId) start -= 1;
  return start;
}

/**
 * Previous-block target (NV-2): restart the current block, unless the playhead is still within the
 * first two seconds of a block start, in which case go to the start of the previous block.
 * `secondsIntoCurrentSentence` is the audio time already played of the current sentence.
 */
export function previousBlockTarget(
  sentences: readonly SessionSentence[],
  index: number,
  secondsIntoCurrentSentence: number,
  windowSeconds: number = PREVIOUS_BLOCK_WINDOW_SECONDS,
): number {
  if (sentences.length === 0) return 0;
  if (index < 0 || index >= sentences.length) return 0;
  const start = blockStartIndex(sentences, index);
  const atBlockStart = index === start;
  const withinWindow = Number.isFinite(secondsIntoCurrentSentence) && secondsIntoCurrentSentence <= windowSeconds;
  if (!atBlockStart || !withinWindow) return start;
  if (start === 0) return 0;
  return blockStartIndex(sentences, start - 1);
}

/**
 * Next sentence after `index` that is not in `skipped`, or null on the last one (Next on the last
 * sentence finishes the session, like NV-4 for blocks).
 */
export function nextSentenceTarget(
  sentences: readonly SessionSentence[],
  index: number,
  skipped: ReadonlySet<number> = new Set(),
): number | null {
  for (let next = Math.max(0, index + 1); next < sentences.length; next += 1) {
    if (!skipped.has(next)) return next;
  }
  return null;
}

/**
 * Previous-sentence target: restart the current sentence once more than two seconds of it have
 * played; otherwise the closest earlier sentence that is not skipped. At the first sentence (or
 * with nothing earlier to play) it restarts the current one, never below 0.
 */
export function previousSentenceTarget(
  sentences: readonly SessionSentence[],
  index: number,
  secondsIntoCurrentSentence: number,
  skipped: ReadonlySet<number> = new Set(),
  windowSeconds: number = PREVIOUS_BLOCK_WINDOW_SECONDS,
): number {
  if (sentences.length === 0 || index < 0) return 0;
  const current = Math.min(index, sentences.length - 1);
  if (Number.isFinite(secondsIntoCurrentSentence) && secondsIntoCurrentSentence > windowSeconds) return current;
  for (let previous = current - 1; previous >= 0; previous -= 1) {
    if (!skipped.has(previous)) return previous;
  }
  return current;
}

/** Character-proportional estimate of the word at `progress` (0..1) when timings are missing. */
export function estimateCharRange(
  text: string,
  progress: number,
): { charStart: number; charEnd: number } {
  const clamped = clamp(progress, 0, 1);
  const target = Math.floor(clamped * text.length);
  const start = text.lastIndexOf(' ', Math.max(0, target - 1)) + 1;
  const nextSpace = text.indexOf(' ', target);
  const end = nextSpace === -1 ? text.length : nextSpace;
  return { charStart: Math.min(start, end), charEnd: Math.max(start, end) };
}
