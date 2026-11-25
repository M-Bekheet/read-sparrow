/**
 * Word timings from the model's `durations` output, plus the character-proportional estimate used
 * when timings are missing or fail validation (PRD HL-2).
 *
 * The model returns one duration per input token, in frames, at any `speed`; the leading pad token
 * has its own duration. Word time is therefore the cumulative sum of the durations of the tokens
 * before and including the word's tokens. Kitten's frame length is derived from each output
 * (samples ÷ total frames), as the vendor implementation does, instead of being a constant.
 */

import type { WordTiming } from './types';
import type { WordSpan } from './text';

export const SAMPLE_RATE = 24000;
/** HeadTTS-style small negative start offset so the highlight does not lag the first phoneme. */
export const START_OFFSET_SECONDS = 0.01;
/** Audio length may differ from the duration sum by this fraction before timings are rejected. */
export const DURATION_TOLERANCE = 0.1;

export interface DurationTimingInput {
  /** One duration per input token (frames), including the pad and end tokens. */
  durations: ArrayLike<number>;
  /** Seconds per duration frame. */
  frameSeconds: number;
  /** Word index per input token, -1 for pads, spaces and punctuation. */
  tokenWords: readonly number[];
  /** Source span per word index. */
  words: readonly WordSpan[];
  /** Samples in the returned waveform. */
  sampleCount: number;
  sampleRate?: number;
}

function round(seconds: number): number {
  return Math.round(seconds * 1000) / 1000;
}

/**
 * Converts token durations to word timings. Returns `undefined` when the durations cannot be
 * trusted: length mismatch, non-finite or negative values, empty words, non-monotonic order, or a
 * total that is more than 10% away from the waveform length. The caller then omits `words` and the
 * UI falls back to `estimateWordTimings`.
 */
export function wordTimingsFromDurations(input: DurationTimingInput): WordTiming[] | undefined {
  const { durations, tokenWords, words, sampleCount } = input;
  const sampleRate = input.sampleRate ?? SAMPLE_RATE;
  const frameSeconds = input.frameSeconds;
  if (
    durations.length === 0 ||
    durations.length !== tokenWords.length ||
    sampleCount <= 0 ||
    !(frameSeconds > 0)
  ) {
    return undefined;
  }

  const startByWord = new Map<number, number>();
  const endByWord = new Map<number, number>();
  let time = 0;
  for (let index = 0; index < durations.length; index += 1) {
    const frames = durations[index];
    if (frames === undefined || !Number.isFinite(frames) || frames < 0) return undefined;
    const seconds = frames * frameSeconds;
    const word = tokenWords[index] ?? -1;
    if (word >= 0) {
      if (!startByWord.has(word)) startByWord.set(word, time);
      endByWord.set(word, time + seconds);
    }
    time += seconds;
  }

  if (time <= 0) return undefined;
  const expected = sampleCount / sampleRate;
  if (Math.abs(time - expected) > expected * DURATION_TOLERANCE) return undefined;

  const timings: WordTiming[] = [];
  let previousEnd = 0;
  for (const [word, span] of words.entries()) {
    const start = startByWord.get(word);
    const end = endByWord.get(word);
    if (start === undefined || end === undefined) continue;
    if (!(end > start)) return undefined;
    if (start < previousEnd - 1e-6) return undefined;
    if (span.charEnd <= span.charStart) return undefined;
    const adjustedStart = Math.max(0, start - START_OFFSET_SECONDS);
    timings.push({
      start: round(Math.min(adjustedStart, end)),
      end: round(Math.max(end, adjustedStart + 0.001)),
      charStart: span.charStart,
      charEnd: span.charEnd,
    });
    previousEnd = end;
  }
  return timings.length > 0 ? timings : undefined;
}

/** A word of `text` with its character span, for the estimated fallback. */
export interface EstimatedWord {
  charStart: number;
  charEnd: number;
}

/**
 * Splits text into highlightable words: letters/digits with internal apostrophes or hyphens.
 * Punctuation and whitespace are not words (matching what the UI should mark).
 */
export function splitHighlightWords(text: string): EstimatedWord[] {
  const words: EstimatedWord[] = [];
  const pattern = /[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu;
  let match = pattern.exec(text);
  while (match !== null) {
    words.push({ charStart: match.index, charEnd: match.index + match[0].length });
    match = pattern.exec(text);
  }
  return words;
}

/**
 * Character-proportional word timing for `duration` seconds of audio. Deterministic, monotonic and
 * always covers the whole audio; used when the model gives no usable word timing (HL-2).
 */
export function estimateWordTimings(text: string, duration: number): WordTiming[] {
  const words = splitHighlightWords(text);
  if (words.length === 0 || !Number.isFinite(duration) || duration <= 0) return [];
  const lengths = words.map((word) => Math.max(1, word.charEnd - word.charStart));
  const total = lengths.reduce((sum, length) => sum + length, 0);
  const timings: WordTiming[] = [];
  let time = 0;
  for (const [index, word] of words.entries()) {
    const share = ((lengths[index] ?? 1) / total) * duration;
    const start = round(time);
    const end = round(Math.min(duration, time + share));
    timings.push({
      start,
      end: end > start ? end : round(Math.min(duration, start + 0.001)),
      charStart: word.charStart,
      charEnd: word.charEnd,
    });
    time += share;
  }
  return timings;
}
