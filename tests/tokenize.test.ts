import { describe, expect, it } from 'vitest';
import {
  END_ID,
  MAX_PHONEME_TOKENS,
  buildTokenChunks,
  kittenVocab,
  splitTokens,
  tokenizePhonemes,
  unknownPhonemes,
  type Vocab,
} from '../src/engine/tokenize';

/** A miniature vocabulary (ids are not contiguous, like the real one). */
function tinyVocab(entries: Record<string, number>): Vocab {
  return { byChar: new Map(Object.entries(entries)) };
}

const VOCAB = tinyVocab({
  ' ': 16,
  a: 40,
  b: 41,
  ':': 2,
  ',': 3,
  '.': 4,
  'ˈ': 156,
  // 90 is intentionally missing to emulate the gaps in the real vocabulary.
  z: 177,
});

describe('kittenVocab', () => {
  it('is the Kitten TTS 2 nano vocabulary', () => {
    const vocab = kittenVocab();
    expect(vocab.byChar.get(' ')).toBe(16);
    expect(vocab.byChar.get('…')).toBe(END_ID);
    expect(vocab.byChar.get('ˈ')).toBeDefined();
    // misaki's single-letter diphthongs and affricates.
    for (const symbol of ['I', 'W', 'A', 'O', 'Y', 'ʤ', 'ʧ', 'ᵊ', 'T']) expect(vocab.byChar.has(symbol), symbol).toBe(true);
    // Spanish symbols.
    for (const symbol of ['θ', 'ɣ', 'β', 'ð', 'ɲ', 'ʎ', 'x', 'ɾ', 'r']) expect(vocab.byChar.has(symbol), symbol).toBe(true);
  });

  it('reads parentheses as commas, like the vendor', () => {
    const vocab = kittenVocab();
    expect(vocab.byChar.get('(')).toBe(vocab.byChar.get(','));
    expect(vocab.byChar.get(')')).toBe(vocab.byChar.get(','));
  });

  it('reports symbols it cannot represent', () => {
    expect(unknownPhonemes('aɝb', kittenVocab())).toEqual(['ɝ']);
  });
});

describe('tokenizePhonemes', () => {
  it('maps characters to ids and keeps the word map consistent', () => {
    const { ids, words } = tokenizePhonemes('ab za', [0, 0, -1, 1, 1], VOCAB);
    expect(ids).toEqual([40, 41, 16, 177, 40]);
    expect(words).toEqual([0, 0, -1, 1, 1]);
  });

  it('drops characters missing from the vocabulary together with their word entries', () => {
    const { ids, words } = tokenizePhonemes('aːb', [0, 0, 1], VOCAB);
    expect(ids).toEqual([40, 41]);
    expect(words).toEqual([0, 1]);
  });
});

describe('splitTokens', () => {
  it('frames every chunk as [pad, ...ids, end, pad]', () => {
    const chunks = splitTokens([40, 40, 41], [0, 0, 1], VOCAB, 10);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.inputIds).toEqual([0, 40, 40, 41, END_ID, 0]);
    expect(chunks[0]?.tokenWords).toEqual([-1, 0, 0, 1, -1, -1]);
  });

  it('splits long inputs at word boundaries and prefers punctuation', () => {
    // 4 words of 3 tokens each, with a comma after the second word.
    const ids: number[] = [];
    const words: number[] = [];
    const wordTokens = 3;
    for (let word = 0; word < 4; word += 1) {
      for (let token = 0; token < wordTokens; token += 1) {
        ids.push(40);
        words.push(word);
      }
      if (word === 1) {
        ids.push(3); // comma
        words.push(-1);
      }
    }
    const chunks = splitTokens(ids, words, VOCAB, 8);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.inputIds[0]).toBe(0);
      expect(chunk.inputIds.slice(-2)).toEqual([END_ID, 0]);
      expect(chunk.inputIds.length).toBeLessThanOrEqual(8 + 3);
      expect(chunk.tokenWords.length).toBe(chunk.inputIds.length);
    }
    // Every word survives exactly once and in order.
    const rebuilt = chunks.flatMap((chunk) => chunk.tokenWords.slice(1, -2));
    expect(rebuilt).toEqual(words);
    // The first cut happens after the comma, not in the middle of a word.
    const first = chunks[0];
    expect(first?.inputIds[first.inputIds.length - 3]).toBe(3);
  });

  it('hard-splits a single word longer than the limit', () => {
    const ids = Array.from({ length: 25 }, () => 40);
    const words = Array.from({ length: 25 }, () => 7);
    const chunks = splitTokens(ids, words, VOCAB, 10);
    expect(chunks).toHaveLength(3);
    expect(chunks.every((chunk) => chunk.inputIds.length <= 13)).toBe(true);
    expect(chunks.flatMap((chunk) => chunk.tokenWords.slice(1, -2))).toEqual(words);
  });

  it('builds chunks from real phonemes', () => {
    const long = Array.from({ length: 200 }, (_, index) => (index % 20 === 19 ? 'ab, ' : 'ab ')).join('');
    const charToWord = Array.from({ length: Array.from(long).length }, () => 0);
    const chunks = buildTokenChunks(long, charToWord, VOCAB, MAX_PHONEME_TOKENS);
    expect(chunks.length).toBeGreaterThan(0);
    expect(chunks.every((chunk) => chunk.inputIds.length <= MAX_PHONEME_TOKENS + 3)).toBe(true);
    const tokenCount = chunks.reduce((sum, chunk) => sum + chunk.inputIds.length - 3, 0);
    expect(tokenCount).toBe(
      Array.from(long).filter((char) => char === 'a' || char === 'b' || char === ' ' || char === ',').length,
    );
  });
});
