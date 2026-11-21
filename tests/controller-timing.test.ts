import { describe, expect, it } from 'vitest';
import { estimateCharRange, wordIndexAtTime } from '../src/offscreen/controller';
import type { WordTiming } from '../src/engine/types';

const words: WordTiming[] = [
  { start: 0.1, end: 0.4, charStart: 0, charEnd: 5 },
  { start: 0.5, end: 0.9, charStart: 6, charEnd: 11 },
  { start: 1.0, end: 1.3, charStart: 12, charEnd: 17 },
];

describe('word position lookup', () => {
  it('returns null before the first word', () => {
    expect(wordIndexAtTime(words, 0)).toBeNull();
    expect(wordIndexAtTime(words, 0.099)).toBeNull();
    expect(wordIndexAtTime([], 1)).toBeNull();
  });

  it('finds the word playing at a given time', () => {
    expect(wordIndexAtTime(words, 0.1)).toBe(0);
    expect(wordIndexAtTime(words, 0.45)).toBe(0);
    expect(wordIndexAtTime(words, 0.5)).toBe(1);
    expect(wordIndexAtTime(words, 0.95)).toBe(1);
    expect(wordIndexAtTime(words, 1.05)).toBe(2);
  });

  it('keeps the last word during trailing silence', () => {
    expect(wordIndexAtTime(words, 10)).toBe(2);
  });
});

describe('estimated word range', () => {
  const text = 'one two three';

  it('maps progress to character ranges inside the text', () => {
    expect(estimateCharRange(text, 0)).toEqual({ charStart: 0, charEnd: 3 });
    expect(estimateCharRange(text, 0.5)).toEqual({ charStart: 4, charEnd: 7 });
    expect(estimateCharRange(text, 1)).toEqual({ charStart: 8, charEnd: 13 });
  });

  it('clamps progress outside 0..1', () => {
    expect(estimateCharRange(text, -1)).toEqual({ charStart: 0, charEnd: 3 });
    expect(estimateCharRange(text, 2)).toEqual({ charStart: 8, charEnd: 13 });
  });

  it('never returns an inverted range', () => {
    for (let progress = 0; progress <= 1; progress += 0.01) {
      const range = estimateCharRange(text, progress);
      expect(range.charStart).toBeLessThanOrEqual(range.charEnd);
      expect(range.charStart).toBeGreaterThanOrEqual(0);
      expect(range.charEnd).toBeLessThanOrEqual(text.length);
    }
  });
});
