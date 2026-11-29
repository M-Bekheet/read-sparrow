import { describe, expect, it } from 'vitest';
import {
  DURATION_TOLERANCE,
  START_OFFSET_SECONDS,
  estimateWordTimings,
  splitHighlightWords,
  wordTimingsFromDurations,
} from '../src/engine/timing';

/** 25 ms frames for the test; Kitten derives the frame length from each output. */
const FRAME_SECONDS = 0.025;

const WORDS = [
  { charStart: 0, charEnd: 2 },
  { charStart: 3, charEnd: 5 },
];

describe('wordTimingsFromDurations', () => {
  it('converts frames to seconds and groups tokens by word', () => {
    // Token 0 is the leading pad, 1–2 belong to word 0, 3 to word 1, 4 is the trailing pad.
    const durations = [1, 2, 2, 4, 1];
    const result = wordTimingsFromDurations({
      frameSeconds: FRAME_SECONDS,
      durations,
      tokenWords: [-1, 0, 0, 1, -1],
      words: WORDS,
      sampleCount: Math.round(10 * FRAME_SECONDS * 24000),
    });
    expect(result).toBeDefined();
    const [first, second] = result ?? [];
    expect(first?.start).toBeCloseTo(FRAME_SECONDS - START_OFFSET_SECONDS, 3);
    expect(first?.end).toBeCloseTo(5 * FRAME_SECONDS, 3);
    expect(second?.start).toBeCloseTo(5 * FRAME_SECONDS - START_OFFSET_SECONDS, 3);
    expect(second?.end).toBeCloseTo(9 * FRAME_SECONDS, 3);
    expect(first?.charStart).toBe(0);
    expect(first?.charEnd).toBe(2);
    expect(second?.charStart).toBe(3);
    expect(second?.charEnd).toBe(5);
  });

  it('accepts totals within the 10% tolerance', () => {
    const durations = [10, 10];
    const expected = 20 * FRAME_SECONDS;
    const inside = wordTimingsFromDurations({
      frameSeconds: FRAME_SECONDS,
      durations,
      tokenWords: [0, -1],
      words: WORDS,
      sampleCount: Math.round(expected * 1.05 * 24000),
    });
    expect(inside).toBeDefined();
    const outside = wordTimingsFromDurations({
      frameSeconds: FRAME_SECONDS,
      durations,
      tokenWords: [0, -1],
      words: WORDS,
      sampleCount: Math.round(expected * (1 + DURATION_TOLERANCE * 1.5) * 24000),
    });
    expect(outside).toBeUndefined();
  });

  it('rejects unusable duration output', () => {
    const base = {
      frameSeconds: FRAME_SECONDS,
      tokenWords: [-1, 0, 0, 1, -1],
      words: WORDS.slice(0, 1),
      sampleCount: 6000,
    };
    expect(wordTimingsFromDurations({ ...base, durations: [1, 2, 2, 4] })).toBeUndefined();
    expect(wordTimingsFromDurations({ ...base, durations: [1, 2, -1, 4, 1] })).toBeUndefined();
    expect(wordTimingsFromDurations({ ...base, durations: [1, 0, 0, 4, 1] })).toBeUndefined();
    expect(wordTimingsFromDurations({ ...base, durations: [1, NaN, 2, 4, 1] })).toBeUndefined();
    expect(
      wordTimingsFromDurations({
      frameSeconds: FRAME_SECONDS,
        durations: [0, 0, 0, 0, 0],
        tokenWords: base.tokenWords,
        words: base.words,
        sampleCount: 6000,
      }),
    ).toBeUndefined();
    expect(
      wordTimingsFromDurations({
      frameSeconds: FRAME_SECONDS,
        durations: [],
        tokenWords: [],
        words: [],
        sampleCount: 0,
      }),
    ).toBeUndefined();
  });

  it('skips words that produced no tokens', () => {
    const result = wordTimingsFromDurations({
      frameSeconds: FRAME_SECONDS,
      durations: [1, 4, 1],
      tokenWords: [-1, 1, -1],
      words: WORDS,
      sampleCount: Math.round(6 * FRAME_SECONDS * 24000),
    });
    expect(result).toHaveLength(1);
    expect(result?.[0]?.charStart).toBe(3);
  });

  it('never overlaps and stays monotonic', () => {
    const result = wordTimingsFromDurations({
      frameSeconds: FRAME_SECONDS,
      durations: [1, 3, 1, 5, 1],
      tokenWords: [-1, 0, -1, 1, -1],
      words: WORDS,
      sampleCount: Math.round(11 * FRAME_SECONDS * 24000),
    });
    expect(result).toHaveLength(2);
    for (let index = 1; index < (result?.length ?? 0); index += 1) {
      const previous = result?.[index - 1];
      const current = result?.[index];
      expect((current?.start ?? 0) >= (previous?.start ?? 0)).toBe(true);
      expect((current?.start ?? 0) >= (previous?.end ?? 0)).toBe(true);
    }
  });
});

describe('estimateWordTimings', () => {
  it('splits words with their character spans', () => {
    expect(splitHighlightWords('Hello, world!')).toEqual([
      { charStart: 0, charEnd: 5 },
      { charStart: 7, charEnd: 12 },
    ]);
  });

  it('is character-proportional, monotonic and covers the duration', () => {
    const text = 'uno dos tres';
    const timings = estimateWordTimings(text, 1.5);
    expect(timings).toHaveLength(3);
    expect(timings[0]?.charStart).toBe(0);
    expect(timings[2]?.charEnd).toBe(text.length);
    expect(timings[0]?.start).toBe(0);
    expect(timings[2]?.end).toBeCloseTo(1.5, 3);
    for (let index = 1; index < timings.length; index += 1) {
      expect((timings[index]?.start ?? 0) >= (timings[index - 1]?.end ?? 0) - 0.001).toBe(true);
    }
    // Every word gets a positive slot.
    for (const timing of timings) expect(timing.end).toBeGreaterThan(timing.start);
  });

  it('handles empty text and zero duration', () => {
    expect(estimateWordTimings('', 1)).toEqual([]);
    expect(estimateWordTimings('hola', 0)).toEqual([]);
    expect(estimateWordTimings('!!!', 1)).toEqual([]);
  });
});

describe('wordTimingsFromDurations frame length', () => {
  it('uses the frame length it is given (Kitten: samples per frame from the output)', () => {
    const frameSeconds = 300 / 24000;
    const result = wordTimingsFromDurations({
      durations: [2, 4, 4, 2],
      frameSeconds,
      tokenWords: [-1, 0, 1, -1],
      words: WORDS,
      sampleCount: 12 * 300,
    });
    expect(result?.[1]?.end).toBeCloseTo(10 * frameSeconds, 3);
  });

  it('rejects a non-positive frame length', () => {
    expect(
      wordTimingsFromDurations({ durations: [1, 2], frameSeconds: 0, tokenWords: [-1, 0], words: WORDS, sampleCount: 100 }),
    ).toBeUndefined();
  });
});
