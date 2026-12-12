import { describe, expect, it } from 'vitest';
import type { SessionSentence } from '../src/shared/messages';
import {
  areValidWordTimings,
  blockGap,
  blockStartIndex,
  estimateCharRange,
  nextBlockStart,
  nextSentenceTarget,
  previousBlockTarget,
  previousSentenceTarget,
  rebaseWords,
  seekWindow,
  wordIndexAtTime,
} from '../src/offscreen/plan';

function sentence(
  id: string,
  blockId: string,
  text: string,
  extra: Partial<SessionSentence> = {},
): SessionSentence {
  return { id, blockId, text, lang: 'en', ...extra };
}

describe('PB-5 sentence gaps', () => {
  const first = sentence('s0', 'b0', 'One.');
  const sameBlock = sentence('s1', 'b0', 'Two.');
  const nextBlock = sentence('s2', 'b1', 'Three.');

  it('adds the block gap after a heading and between blocks', () => {
    expect(blockGap(sentence('h0', 'b0', 'Title', { kind: 'heading' }), sameBlock)).toBe(0.3);
    expect(blockGap(first, nextBlock)).toBe(0.3);
  });

  it('adds no gap inside a block or after the last sentence', () => {
    expect(blockGap(first, sameBlock)).toBe(0);
    expect(blockGap(first, undefined)).toBe(0);
  });
});

describe('seek window (SK-2)', () => {
  const text = 'The quick brown fox jumps.';

  it('starts at the beginning of the word at the offset', () => {
    expect(seekWindow(text, 4)).toEqual({ start: 4, text: 'quick brown fox jumps.' });
    expect(seekWindow(text, 8)).toEqual({ start: 4, text: 'quick brown fox jumps.' });
    expect(seekWindow(text, 10)).toEqual({ start: 10, text: 'brown fox jumps.' });
  });

  it('skips whitespace forward and trims leading punctuation', () => {
    expect(seekWindow('Hello, world.', 6)).toEqual({ start: 7, text: 'world.' });
    expect(seekWindow('Hello, world.', 5)).toEqual({ start: 0, text: 'Hello, world.' });
    expect(seekWindow('“Hello” again', 1)).toEqual({ start: 1, text: 'Hello” again' });
  });

  it('clamps out-of-range offsets and handles empty text', () => {
    expect(seekWindow(text, -5)).toEqual({ start: 0, text });
    expect(seekWindow(text, 999)).toEqual({ start: 20, text: 'jumps.' });
    expect(seekWindow('', 4)).toEqual({ start: 0, text: '' });
    expect(seekWindow('   ', 1)).toEqual({ start: 0, text: '   ' });
  });

  it('rebases word spans into full-sentence coordinates', () => {
    const words = [{ start: 0, end: 0.4, charStart: 0, charEnd: 5 }];
    expect(rebaseWords(words, 10)).toEqual([{ start: 0, end: 0.4, charStart: 10, charEnd: 15 }]);
    // The input is never mutated.
    expect(words[0]?.charStart).toBe(0);
  });

  it('rejects invalid engine timings so the UI can estimate', () => {
    const textLength = 11;
    expect(areValidWordTimings([], textLength)).toBe(false);
    expect(
      areValidWordTimings([{ start: 0, end: 0.2, charStart: 0, charEnd: 5 }], textLength),
    ).toBe(true);
    expect(
      areValidWordTimings([{ start: 0.3, end: 0.2, charStart: 0, charEnd: 5 }], textLength),
    ).toBe(false);
    expect(
      areValidWordTimings([{ start: 0, end: 0.2, charStart: 0, charEnd: 50 }], textLength),
    ).toBe(false);
    expect(
      areValidWordTimings(
        [
          { start: 0, end: 0.4, charStart: 0, charEnd: 5 },
          { start: 0.3, end: 0.6, charStart: 6, charEnd: 11 },
        ],
        textLength,
      ),
    ).toBe(false);
  });
});

describe('paragraph navigation (NV-1, NV-2, NV-4)', () => {
  const sentences: SessionSentence[] = [
    sentence('s0', 'b0', 'First.'),
    sentence('s1', 'b0', 'Second.'),
    sentence('s2', 'b1', 'Third.'),
    sentence('s3', 'b1', 'Fourth.'),
    sentence('s4', 'b2', 'Fifth.'),
  ];

  it('finds the first sentence of the next block', () => {
    expect(nextBlockStart(sentences, 0)).toBe(2);
    expect(nextBlockStart(sentences, 1)).toBe(2);
    expect(nextBlockStart(sentences, 2)).toBe(4);
    expect(nextBlockStart(sentences, 4)).toBeNull();
  });

  it('finds block starts', () => {
    expect(blockStartIndex(sentences, 1)).toBe(0);
    expect(blockStartIndex(sentences, 3)).toBe(2);
    expect(blockStartIndex(sentences, 4)).toBe(4);
  });

  it('restarts the current block after two seconds', () => {
    expect(previousBlockTarget(sentences, 3, 5)).toBe(2);
    expect(previousBlockTarget(sentences, 1, 5)).toBe(0);
  });

  it('goes to the previous block within two seconds of a block start', () => {
    expect(previousBlockTarget(sentences, 2, 1)).toBe(0);
    expect(previousBlockTarget(sentences, 4, 0.5)).toBe(2);
  });

  it('restarts the first block at the top of the page', () => {
    expect(previousBlockTarget(sentences, 0, 0)).toBe(0);
    expect(previousBlockTarget([], 0, 0)).toBe(0);
  });
});

describe('sentence navigation', () => {
  const sentences: SessionSentence[] = [
    sentence('s0', 'b0', 'First.'),
    sentence('s1', 'b0', 'Second.'),
    sentence('s2', 'b1', 'Third.'),
    sentence('s3', 'b1', 'Fourth.'),
    sentence('s4', 'b2', 'Fifth.'),
  ];

  it('nextSentenceTarget moves one sentence, across blocks, and is null on the last', () => {
    expect(nextSentenceTarget(sentences, 0)).toBe(1);
    expect(nextSentenceTarget(sentences, 1)).toBe(2);
    expect(nextSentenceTarget(sentences, 3)).toBe(4);
    expect(nextSentenceTarget(sentences, 4)).toBeNull();
    expect(nextSentenceTarget([], 0)).toBeNull();
  });

  it('nextSentenceTarget steps over skipped sentences', () => {
    expect(nextSentenceTarget(sentences, 0, new Set([1, 2]))).toBe(3);
    expect(nextSentenceTarget(sentences, 2, new Set([3, 4]))).toBeNull();
  });

  it('previousSentenceTarget restarts the current sentence after more than two seconds', () => {
    expect(previousSentenceTarget(sentences, 3, 2.1)).toBe(3);
    expect(previousSentenceTarget(sentences, 0, 9)).toBe(0);
  });

  it('previousSentenceTarget goes to the previous sentence within two seconds (inclusive)', () => {
    expect(previousSentenceTarget(sentences, 3, 0)).toBe(2);
    expect(previousSentenceTarget(sentences, 3, 2)).toBe(2);
    expect(previousSentenceTarget(sentences, 2, 1)).toBe(1);
  });

  it('previousSentenceTarget skips skipped sentences and is clamped at 0', () => {
    expect(previousSentenceTarget(sentences, 3, 0, new Set([2, 1]))).toBe(0);
    // Nothing earlier is playable: restart the current one rather than land on a skipped sentence.
    expect(previousSentenceTarget(sentences, 2, 0, new Set([0, 1]))).toBe(2);
    expect(previousSentenceTarget(sentences, 0, 0)).toBe(0);
    expect(previousSentenceTarget([], 0, 0)).toBe(0);
    expect(previousSentenceTarget(sentences, -3, 0)).toBe(0);
  });

  it('previousSentenceTarget clamps an index past the end', () => {
    expect(previousSentenceTarget(sentences, 99, 0)).toBe(3);
  });

  it('treats a non-finite elapsed time as "just started"', () => {
    expect(previousSentenceTarget(sentences, 3, Number.NaN)).toBe(2);
  });
});

describe('word position lookup', () => {
  const words = [
    { start: 0.1, end: 0.4, charStart: 0, charEnd: 5 },
    { start: 0.5, end: 0.9, charStart: 6, charEnd: 11 },
  ];

  it('returns the word playing at a time', () => {
    expect(wordIndexAtTime(words, 0)).toBeNull();
    expect(wordIndexAtTime(words, 0.45)).toBe(0);
    expect(wordIndexAtTime(words, 0.9)).toBe(1);
    expect(wordIndexAtTime([], 1)).toBeNull();
  });

  it('estimates a character range from progress', () => {
    expect(estimateCharRange('one two three', 0.5)).toEqual({ charStart: 4, charEnd: 7 });
    expect(estimateCharRange('one two three', 5)).toEqual({ charStart: 8, charEnd: 13 });
  });
});
