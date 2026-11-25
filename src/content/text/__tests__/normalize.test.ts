import { describe, expect, it } from 'vitest';
import { extract } from '../extract';
import { collectWordSet, normalizePlainText, normalizeSlices } from '../normalize';
import { allSentenceText, loadFixture } from './helpers';

describe('text normalization', () => {
  it('removes soft hyphens, zero-width characters and collapses whitespace', () => {
    expect(normalizePlainText('soft\u00adhyphen')).toBe('softhyphen');
    expect(normalizePlainText('zero\u200bwidth\u2060space')).toBe('zerowidthspace');
    expect(normalizePlainText('  many \n\t spaces  ')).toBe('many spaces');
    expect(normalizePlainText('non\u00a0breaking space')).toBe('non breaking space');
  });

  it('dehyphenates a line break only when the joined form is known on the page', () => {
    const words = new Set(['hyphenated']);
    expect(normalizePlainText('hyphen-\nated', { wordSet: words })).toBe('hyphenated');
    expect(normalizePlainText('hyphen-\r\n    ated', { wordSet: words })).toBe('hyphenated');
    // Without evidence the explicit hyphen is kept, but the line break is removed.
    expect(normalizePlainText('hyphen-\nated')).toBe('hyphen-ated');
    expect(normalizePlainText('well-\nknown', { wordSet: words })).toBe('well-known');
    expect(normalizePlainText('well-\r\nknown', { wordSet: words })).toBe('well-known');
    // A hyphen that is not a line break is untouched.
    expect(normalizePlainText('long-debated plan')).toBe('long-debated plan');
  });

  it('rejoins soft hyphens at a line break and respects the safety conditions', () => {
    expect(normalizePlainText('soft\u00ad\nhyphen')).toBe('softhyphen');
    // Left part must be at least two letters.
    expect(normalizePlainText('a-\nb', { wordSet: new Set(['ab']) })).toBe('a-b');
    // Uppercase continuation is a new sentence/name, not a layout break.
    expect(normalizePlainText('hyphen-\nAted', { wordSet: new Set(['hyphenated']) })).toBe(
      'hyphen-Ated',
    );
  });

  it('collects the page word set used for dehyphenation', () => {
    const words = collectWordSet('A hyphenated word and hyphen-\nated plus well-known.');
    expect(words.has('hyphenated')).toBe(true);
    expect(words.has('well-known')).toBe(true);
    expect(words.has('wellknown')).toBe(false);
  });

  it('extracts a paragraph with soft hyphens, dehyphenation and an explicit compound', () => {
    const document = loadFixture('soft-hyphen.html');
    const extraction = extract(document, { mode: 'main' });
    const text = allSentenceText(extraction);
    const words = collectWordSet(document.body.textContent ?? '');

    expect(text).toContain('extremely');
    expect(text).toContain('softhyphenated');
    expect(text).toContain('hyphenated appears normally');
    expect(text).toContain('already known elsewhere');
    expect(text).toContain('well-known');
    expect(text).not.toContain('wellknown');
    expect(text).not.toContain('\u00ad');
    expect(text).not.toContain('hyphen- ated');
    expect(text).not.toContain('well- known');

    // Decimal is untouched here; abbreviations are not split into their own sentences.
    expect(text).toContain('3.14');
    const sentences = extraction.sentences.map((sentence) => sentence.text);
    expect(sentences.some((sentence) => sentence.trim() === 'Mr.')).toBe(false);

    for (const sentence of extraction.sentences) {
      const range = extraction.segmentMap.rangeFor(sentence.id);
      expect(range).not.toBeNull();
      expect(normalizePlainText(range?.toString() ?? '', { wordSet: words })).toBe(sentence.text);
    }
  });
});

describe('normalization across text nodes', () => {
  it('joins a hyphen + soft hyphen + line break marker without consulting the word set', () => {
    expect(normalizePlainText('ex-­\ntraordinary')).toBe('extraordinary');
  });
});

describe('ordinary hyphens next to the PDF marker rule', () => {
  it('keeps "well- known" when a space separates the hyphen from a plain line break', () => {
    expect(normalizePlainText('well- known')).toBe('well- known');
  });
});

describe('normalizeSlices across nodes', () => {
  const slices = (...parts: string[]) =>
    parts.map((part) => {
      const node = { data: part } as unknown as Text;
      return { node, start: 0, end: part.length };
    });

  it('joins the PDF marker across nodes and maps characters back to their nodes', () => {
    const input = slices('ex-', '\u00ad\n', 'ple text');
    const result = normalizeSlices(input);
    expect(result.text).toBe('exple text');
    expect(result.segments[0]?.node).toBe(input[0]?.node);
    expect(result.segments[1]?.node).toBe(input[2]?.node);
  });

  it('does not treat "hyphen, space, line break" as a hyphenation on ordinary pages', () => {
    expect(normalizeSlices(slices('well- ', '\nknown')).text).toBe('well- known');
  });
});
