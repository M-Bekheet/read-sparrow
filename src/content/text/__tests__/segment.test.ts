import { describe, expect, it } from 'vitest';
import {
  HARD_MAX_SENTENCE_CHARS,
  MIN_SENTENCE_CHARS,
  SOFT_MAX_SENTENCE_CHARS,
  segmentSentences,
} from '../segment';

describe('sentence segmentation', () => {
  it('splits ordinary prose into sentences with exact block offsets', () => {
    const text =
      'The city council approved the plan on Tuesday after a long debate. ' +
      'Construction will begin next spring and is expected to take eighteen months.';
    const sentences = segmentSentences(text, 'en');
    expect(sentences).toHaveLength(2);
    for (const sentence of sentences) {
      expect(text.slice(sentence.start, sentence.end)).toBe(sentence.text);
      expect(sentence.text).toBe(sentence.text.trim());
    }
  });

  it('does not split after abbreviations, initials or decimals', () => {
    const text =
      'Mr. Smith arrived at 9 a.m. Dr. Jones had already left the office. ' +
      'J. R. R. Tolkien wrote the books that his son later edited.';
    const sentences = segmentSentences(text, 'en');

    expect(sentences.some((sentence) => sentence.text.includes('Mr. Smith arrived'))).toBe(true);
    expect(sentences.some((sentence) => sentence.text.includes('Dr. Jones'))).toBe(true);
    expect(sentences.some((sentence) => sentence.text.includes('J. R. R. Tolkien'))).toBe(true);
    expect(sentences.some((sentence) => sentence.text === 'a.m.')).toBe(false);

    const decimal = segmentSentences('The measured value is 3.14 and it stays stable.', 'en');
    expect(decimal).toHaveLength(1);
    expect(decimal[0]?.text).toContain('3.14');
  });

  it('handles Spanish abbreviations', () => {
    const text =
      'El Sr. García llegó a las nueve de la mañana. La Sra. López ya se había marchado antes.';
    const sentences = segmentSentences(text, 'es');
    expect(sentences.some((sentence) => sentence.text.includes('El Sr. García'))).toBe(true);
    expect(sentences.some((sentence) => sentence.text.includes('La Sra. López'))).toBe(true);
  });

  it('merges sentences shorter than the minimum with a neighbour in the same block', () => {
    const text = 'Yes. No. The committee approved the plan after a long debate and revisions.';
    const sentences = segmentSentences(text, 'en');
    expect(sentences).toHaveLength(1);
    expect(sentences[0]?.text).toContain('Yes. No.');
    expect(sentences[0]?.text.length).toBeGreaterThanOrEqual(MIN_SENTENCE_CHARS);
  });

  it('splits long sentences at punctuation and hard limits without losing text', () => {
    const clause = 'clause number has several ordinary words in it';
    const text = Array.from({ length: 30 }, (_, index) => `${clause} ${index}`).join(', ') + '.';
    const sentences = segmentSentences(text, 'en');

    expect(sentences.length).toBeGreaterThan(2);
    let previousStart = -1;
    for (const sentence of sentences) {
      const length = sentence.end - sentence.start;
      expect(length).toBeGreaterThan(0);
      expect(length).toBeLessThanOrEqual(HARD_MAX_SENTENCE_CHARS);
      expect(sentence.text).toBe(text.slice(sentence.start, sentence.end));
      expect(sentence.start).toBeGreaterThan(previousStart);
      previousStart = sentence.start;
      if (length > SOFT_MAX_SENTENCE_CHARS) {
        // Only allowed to exceed the soft limit when no punctuation/space boundary was available.
        expect(sentence.text.length).toBeLessThanOrEqual(HARD_MAX_SENTENCE_CHARS);
      } else {
        const lastChar = sentence.text[sentence.text.length - 1];
        expect([';', ':', ',', '—', '–', '.', ' ']).toContain(lastChar);
      }
    }
    expect(sentences.some((sentence) => sentence.text.endsWith(','))).toBe(true);
  });

  it('hard-splits a wall of text at spaces and absorbs an orphan tail', () => {
    const text = 'word '.repeat(150).trim();
    const sentences = segmentSentences(text, 'en');
    expect(sentences.length).toBeGreaterThan(1);
    for (const sentence of sentences) {
      expect(sentence.end - sentence.start).toBeLessThanOrEqual(HARD_MAX_SENTENCE_CHARS);
      expect(sentence.text).not.toBe('');
    }
    const last = sentences[sentences.length - 1];
    expect(last === undefined ? 0 : last.text.length).toBeGreaterThanOrEqual(MIN_SENTENCE_CHARS);
  });

  it('returns no sentences for empty or whitespace-only text', () => {
    expect(segmentSentences('', 'en')).toEqual([]);
    expect(segmentSentences('   \n\t ', 'es')).toEqual([]);
  });
});
