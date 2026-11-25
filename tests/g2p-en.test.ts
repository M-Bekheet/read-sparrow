import { describe, expect, it } from 'vitest';
import {
  toMisakiPhonemes,
  expandCurrency,
  expandDecimal,
  expandYearLike,
  normalizeEnglishText,
  normalizeEnglishWord,
  phonemizeEnglish,
} from '../src/engine/g2p-en';

function spoken(text: string): string[] {
  return normalizeEnglishText(text).refs.map((ref) => ref.text);
}

function sourceWords(text: string): string[] {
  return normalizeEnglishText(text).words.map((word) => text.slice(word.charStart, word.charEnd));
}

describe('English normalization helpers', () => {
  it('expands year-like numbers', () => {
    expect(expandYearLike('1995')).toBe('19 95');
    expect(expandYearLike('1995s')).toBe('19 95s');
    expect(expandYearLike('1500')).toBe('15 hundred');
    expect(expandYearLike('1905')).toBe('19 oh 5');
    expect(expandYearLike('1000')).toBe('1000');
    expect(expandYearLike('12:30')).toBe('12 30');
    expect(expandYearLike('9:05')).toBe('9 oh 5');
    expect(expandYearLike('9:00')).toBe("9 o'clock");
  });

  it('expands currency like kokoro-js', () => {
    expect(expandCurrency('$5')).toBe('5 dollars');
    expect(expandCurrency('$1')).toBe('1 dollar');
    expect(expandCurrency('£2.50')).toBe('2 pounds and 50 pence');
    expect(expandCurrency('$1.01')).toBe('1 dollar and 1 cent');
  });

  it('expands decimals and possessive hints', () => {
    expect(expandDecimal('3.14')).toBe('3 point 1 4');
    expect(normalizeEnglishWord("cat's")).toBe("cat's");
    expect(normalizeEnglishWord("CAT's")).toBe("CAT'S");
    expect(normalizeEnglishWord("X's")).toBe("X's");
  });
});

describe('English text expansion', () => {
  it('expands numbers tied to their source span', () => {
    const text = 'It was 1995.';
    expect(spoken(text)).toEqual(['It', 'was', '19', '95']);
    expect(sourceWords(text)).toEqual(['It', 'was', '1995']);
  });

  it('expands currency, grouped numbers and ranges', () => {
    expect(spoken('Pay $1,250.50 now')).toEqual(['Pay', '1250', 'dollars', 'and', '50', 'cents', 'now']);
    expect(spoken('Pages 10-12')).toEqual(['Pages', '10', 'to', '12']);
    expect(spoken('Over 1,000,000 people')).toEqual(['Over', '1000000', 'people']);
  });

  it('reads URLs as link and reduces emails', () => {
    const text = 'Go to https://example.com/a?b=1 or www.example.org now';
    expect(spoken(text)).toEqual(['Go', 'to', 'link', 'or', 'link', 'now']);
    expect(spoken('Email me@example.com today')).toEqual(['Email', 'email', 'address', 'today']);
    expect(spoken('See example.com for more')).toEqual(['See', 'link', 'for', 'more']);
  });

  it('expands abbreviations', () => {
    expect(spoken('Dr. Smith and Mr. Jones met Mrs. Doe and Ms. Roe')).toEqual([
      'Doctor',
      'Smith',
      'and',
      'Mister',
      'Jones',
      'met',
      'Mrs',
      'Doe',
      'and',
      'Miss',
      'Roe',
    ]);
    expect(spoken('Fruit, etc. and more')).toEqual(['Fruit', 'etc', 'and', 'more']);
  });

  it('keeps punctuation out of word spans', () => {
    const text = 'Hello, world! (Really?)';
    expect(sourceWords(text)).toEqual(['Hello', 'world', 'Really']);
  });

  it('skips emoji without merging neighbouring words', () => {
    const text = 'Great 😀 job 👍🏽 done';
    expect(sourceWords(text)).toEqual(['Great', 'job', 'done']);
    expect(spoken(text)).toEqual(['Great', 'job', 'done']);
    expect(normalizeEnglishText(text).text.trim()).toBe('Great job done');
  });

  it('rejoins hyphenated line breaks', () => {
    const text = 'This is exam-\nple text';
    expect(sourceWords(text)[2]).toBe('exam-\nple');
    expect(spoken(text)).toContain('example');
  });

  it('handles dotted acronyms and times', () => {
    expect(spoken('The U.S.A. team')).toEqual(['The', 'U-S-A', 'team']);
    expect(spoken('At 12:30 we eat')).toEqual(['At', '12', '30', 'we', 'eat']);
  });
});

describe('English phonemization with word alignment', () => {
  it('produces one phoneme word per source word for plain sentences', async () => {
    const text = 'The quick brown fox jumps over the lazy dog.';
    const result = await phonemizeEnglish(text);
    const phonemeWords = result.phonemes.split(/\s+/).filter(Boolean);
    // The final "." is punctuation and stays out of the word count.
    const words = normalizeEnglishText(text).words;
    expect(words).toHaveLength(9);
    expect(phonemeWords.length).toBeGreaterThanOrEqual(9);
    expect(result.charToWord).toHaveLength(Array.from(result.phonemes).length);
    // Every non-space phoneme character maps to a valid word index.
    const chars = Array.from(result.phonemes);
    for (const [index, ch] of chars.entries()) {
      if (/\s/.test(ch)) continue;
      const word = result.charToWord[index];
      expect(word === -1 || (word !== undefined && word >= 0 && word < result.words.length)).toBe(true);
    }
    for (const word of result.words) {
      expect(word.charStart).toBeGreaterThanOrEqual(0);
      expect(word.charEnd).toBeGreaterThan(word.charStart);
      expect(word.charEnd).toBeLessThanOrEqual(text.length);
    }
  });

  it('aligns expansions to the source word that produced them', async () => {
    const text = 'I paid $5.99 yesterday.';
    const result = await phonemizeEnglish(text);
    const words = normalizeEnglishText(text).words;
    const paidIndex = 2;
    const yesterdayIndex = words.length - 1;
    expect(text.slice(words[paidIndex]?.charStart, words[paidIndex]?.charEnd)).toBe('$5.99');
    let sawPaidPhonemes = 0;
    for (const word of result.charToWord) {
      if (word === paidIndex) sawPaidPhonemes += 1;
    }
    expect(sawPaidPhonemes).toBeGreaterThan(0);
    expect(text.slice(words[yesterdayIndex]?.charStart, words[yesterdayIndex]?.charEnd)).toBe(
      'yesterday',
    );
  });

  it('keeps punctuation in the phoneme string but not in the map', async () => {
    const result = await phonemizeEnglish('Hello, world!');
    expect(result.phonemes).toContain(',');
    expect(result.phonemes).toContain('!');
    const commaIndex = result.phonemes.indexOf(',');
    expect(result.charToWord[commaIndex]).toBe(-1);
  });

  it('maps eSpeak IPA to the misaki alphabet Kitten was trained on, keeping the word map', async () => {
    const result = await phonemizeEnglish('My house is gold, John.');
    // aɪ → I, aʊ → W, oʊ → O, dʒ → ʤ; no length marks remain.
    expect(result.phonemes).toContain('mI');
    expect(result.phonemes).toContain('hˈWs');
    expect(result.phonemes).toContain('ɡˈOld');
    expect(result.phonemes).toContain('ʤ');
    expect(result.phonemes).not.toContain('ː');
    expect(result.charToWord).toHaveLength(Array.from(result.phonemes).length);
  });
});

describe('toMisakiPhonemes', () => {
  it('rewrites sequences and inherits the word of the first character', () => {
    const out = toMisakiPhonemes({ phonemes: 'aɪ tʃɜːɾ', charToWord: [0, 0, -1, 1, 1, 1, 1, 1], words: [] });
    expect(out.phonemes).toBe('I ʧɜɹT');
    expect(out.charToWord).toEqual([0, -1, 1, 1, 1, 1]);
  });
});
