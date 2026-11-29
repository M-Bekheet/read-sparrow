/**
 * English text normalization and phonemization with word alignment.
 *
 * The normalization and eSpeak NG phonemization are a port of kokoro-js 1.2.1 (`src/phonemize.js`),
 * Apache-2.0, Copyright 2025 the Transformers.js authors. This module only changes *how* the
 * normalization is applied: kokoro-js rewrites the whole string and loses the link between output
 * words and source words, while we tokenize the sentence, expand each token on its own and keep that
 * link so the model's duration output can be turned into word timings. The eSpeak output is then
 * mapped to misaki's alphabet, which the Kitten TTS English voices were trained on
 * (`toMisakiPhonemes`).
 *
 * Only the phonemizer's American English (`en-us`) build is used.
 */

import { phonemize } from 'phonemizer';
import {
  buildNormalizedText,
  phonemizeNormalized,
  replacePhonemeChar,
  replacePhonemes,
  replacePhonemesPattern,
  scanTokens,
  type NormalizedText,
  type Phonemes,
  type ScanRule,
} from './text';

// ---------------------------------------------------------------------------------------------
// Normalization helpers — ported from kokoro-js (`normalize`/`num2str`/`currency`/`point`)
// ---------------------------------------------------------------------------------------------

/**
 * Reads a year-like 4-digit number the way kokoro-js does: 1995 → "19 95", 1995s → "19 95s",
 * 1500 → "15 hundred", 1000 → "1000" (espeak reads it as a word).
 */
export function expandYearLike(raw: string): string {
  if (raw.includes('.')) return raw;
  if (raw.includes(':')) {
    const [hourText, minuteText] = raw.split(':');
    const hour = Number(hourText);
    const minute = Number(minuteText);
    if (minute === 0) return `${hour} o'clock`;
    if (minute < 10) return `${hour} oh ${minute}`;
    return `${hour} ${minute}`;
  }
  const value = parseInt(raw.slice(0, 4), 10);
  if (value < 1100 || value % 1000 < 10) return raw;
  const first = raw.slice(0, 2);
  const last = parseInt(raw.slice(2, 4), 10);
  const plural = raw.endsWith('s') ? 's' : '';
  if (value % 1000 >= 100 && value % 1000 <= 999) {
    if (last === 0) return `${first} hundred${plural}`;
    if (last < 10) return `${first} oh ${last}${plural}`;
  }
  return `${first} ${last}${plural}`;
}

/** "$5" → "5 dollars", "£1.50" → "1 pound and 50 pence". */
export function expandCurrency(raw: string): string {
  const unit = raw[0] === '$' ? 'dollar' : 'pound';
  // kokoro-js drops thousands separators before expanding currency; we do it here because the
  // scanner matches the whole amount (including separators) as one token.
  const amount = raw.slice(1).replace(/,/g, '');
  if (Number.isNaN(Number(amount))) return `${amount} ${unit}s`;
  if (!amount.includes('.')) {
    const plural = amount === '1' ? '' : 's';
    return `${amount} ${unit}${plural}`;
  }
  const [whole, fraction] = amount.split('.');
  const cents = parseInt((fraction ?? '').padEnd(2, '0'), 10);
  const wholeText = whole ?? '';
  const smallUnit = raw[0] === '$' ? (cents === 1 ? 'cent' : 'cents') : cents === 1 ? 'penny' : 'pence';
  return `${wholeText} ${unit}${wholeText === '1' ? '' : 's'} and ${cents} ${smallUnit}`;
}

/** "3.14" → "3 point 1 4" (espeak expands the digits). */
export function expandDecimal(raw: string): string {
  const [whole, fraction] = raw.split('.');
  return `${whole ?? ''} point ${Array.from(fraction ?? '').join(' ')}`.trim();
}

/** Comma-grouped and version-style numbers: "1,000,000" → "1000000", "1.2.3" → "1 2 3". */
export function expandGroupedNumber(raw: string): string {
  const withoutGroups = raw.replace(/(?<=\d),(?=\d)/g, '');
  if (!withoutGroups.includes('.')) return withoutGroups;
  const [head, ...rest] = withoutGroups.split('.');
  return [head, ...rest].join(' ');
}

const ABBREVIATIONS = new Map<string, string>([
  ['dr', 'Doctor'],
  ['mr', 'Mister'],
  ['mrs', 'Mrs'],
  ['ms', 'Miss'],
  ['prof', 'Professor'],
  ['sr', 'Senior'],
  ['jr', 'Junior'],
  ['vs', 'versus'],
  ['etc', 'etc'],
  ['e.g', 'for example'],
  ['i.e', 'that is'],
  ['dept', 'department'],
  ['fig', 'figure'],
  ['approx', 'approximately'],
  ['oz', 'ounces'],
  ['lb', 'pounds'],
  ['km', 'kilometers'],
]);

/**
 * kokoro-js's English `normalize` quirks applied to single words: the "yeah" respelling and the
 * possessive-s devoicing hint for espeak.
 */
export function normalizeEnglishWord(raw: string): string {
  let text = raw;
  text = text.replace(/\b(y)eah?\b/gi, "$1e'a");
  text = text.replace(/(?<=[BCDFGHJ-NP-TV-Z])'?s\b/g, "'S");
  text = text.replace(/(?<=X')S\b/g, 's');
  return text;
}

function dottedAcronym(raw: string): string {
  // kokoro-js: "(?:[A-Za-z]\.){2,} [a-z]" and "(?<=[A-Z])\.(?=[A-Z])" turn dots into hyphens so
  // espeak spells the letters out. We do it per token.
  return raw.replace(/\./g, '-').replace(/-$/, '');
}

// ---------------------------------------------------------------------------------------------
// Scanner rules
// ---------------------------------------------------------------------------------------------

const EMOJI = /\p{Extended_Pictographic}(?:\uFE0F|\u20E3|[\u{1F3FB}-\u{1F3FF}]|\u200D\p{Extended_Pictographic}(?:\uFE0F)?)*/uy;
const URL = /(?:https?:\/\/|www\.)[^\s<>"«»“”]+/iuy;
const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/uy;
const BARE_DOMAIN =
  /[\p{L}\p{N}][\p{L}\p{N}-]*(?:\.[\p{L}\p{N}-]+)*\.(?:com|org|net|edu|gov|mil|io|dev|ai|app|co|me|tv|info|xyz|es|uk|de|fr)(?:[/?#][^\s<>"«»“”]*)?/iu;
const CURRENCY =
  /[$£]\d{1,3}(?:,\d{3})*(?:\.\d+)?(?: hundred| thousand| (?:[bm]|tr)illion)*\b/giu;
const TIME = /(?<!:)\b(?:[1-9]|1[0-2]):[0-5]\d\b(?!:)/uy;
const RANGE = /\d+(?:[.,]\d+)*-\d+(?:[.,]\d+)*/uy;
const DECIMAL = /\d*\.\d+/uy;
const FOUR_DIGITS = /\b\d{4}s?\b/uy;
const GROUPED = /\d+(?:[.,]\d+)+/uy;
const NUMBER = /\d+/uy;
const ABBREVIATION =
  /\b(?:Dr|MR|Mr|MRS|Mrs|MS|Ms|Prof|Sr|Jr|vs|etc|e\.g|i\.e|Dept|Fig|approx|oz|lb|km)\./iuy;
const DOTTED = /(?:[A-Za-z]\.){2,}/uy;
const WORD = /[\p{L}\p{M}]+(?:['’][\p{L}\p{M}]+|-(?:\s*\n\s*)?[\p{L}\p{M}]+)*/uy;

function words(...parts: string[]): string[] {
  return parts.join(' ').split(' ').filter((part) => part.length > 0);
}

export const ENGLISH_SCAN_RULES: readonly ScanRule[] = [
  { re: EMOJI, kind: 'drop' },
  { re: URL, kind: 'word', expand: () => ['link'] },
  { re: EMAIL, kind: 'word', expand: () => ['email', 'address'] },
  { re: CURRENCY, kind: 'word', expand: (raw) => words(expandCurrency(raw)) },
  { re: TIME, kind: 'word', expand: (raw) => words(expandYearLike(raw)) },
  // A range keeps its two sides expandable ("1990-1995" → "19 90 to 19 95").
  {
    re: RANGE,
    kind: 'word',
    expand: (raw) => {
      const [left, right] = raw.split('-');
      const expandSide = (side: string): string => {
        if (/^\d{4}s?$/.test(side)) return expandYearLike(side);
        if (side.includes('.')) return expandDecimal(side);
        return expandGroupedNumber(side);
      };
      return words(expandSide(left ?? ''), 'to', expandSide(right ?? ''));
    },
  },
  { re: DECIMAL, kind: 'word', expand: (raw) => words(expandDecimal(raw)) },
  { re: FOUR_DIGITS, kind: 'word', expand: (raw) => words(expandYearLike(raw)) },
  {
    re: GROUPED,
    kind: 'word',
    expand: (raw) => words(expandGroupedNumber(raw)),
  },
  { re: NUMBER, kind: 'word', expand: (raw) => [raw.replace(/,/g, '')] },
  { re: BARE_DOMAIN, kind: 'word', expand: () => ['link'] },
  {
    re: ABBREVIATION,
    kind: 'word',
    expand: (raw) => {
      const key = raw.slice(0, -1).toLowerCase();
      const replacement = ABBREVIATIONS.get(key);
      return words(replacement ?? raw);
    },
  },
  { re: DOTTED, kind: 'word', expand: (raw) => words(dottedAcronym(raw)) },
  {
    re: WORD,
    kind: 'word',
    expand: (raw) => words(normalizeEnglishWord(raw.replace(/-\s*\n\s*/g, ''))),
  },
];

/** Separator normalization from kokoro-js (quotes, parentheses, CJK punctuation, whitespace). */
export function normalizeEnglishSeparator(separator: string): string {
  let out = '';
  for (const ch of separator) {
    switch (ch) {
      case '‘':
      case '’':
        out += "'";
        break;
      case '«':
        out += '“';
        break;
      case '»':
        out += '”';
        break;
      case '“':
      case '”':
        out += '"';
        break;
      case '(':
        out += '«';
        break;
      case ')':
        out += '»';
        break;
      case '、':
      case '，':
        out += ', ';
        break;
      case '。':
        out += '. ';
        break;
      case '！':
        out += '! ';
        break;
      case '：':
        out += ': ';
        break;
      case '；':
        out += '; ';
        break;
      case '？':
        out += '? ';
        break;
      default:
        out += /\s/.test(ch) ? ' ' : ch;
    }
  }
  return out;
}

/** Scans and expands English text without phonemizing (exported for tests). */
export function normalizeEnglishText(text: string): NormalizedText {
  return buildNormalizedText(scanTokens(text, ENGLISH_SCAN_RULES), normalizeEnglishSeparator);
}

// ---------------------------------------------------------------------------------------------
// Phonemization
// ---------------------------------------------------------------------------------------------

/** Post-replacements applied by kokoro-js after phonemization, in the same order. */
export function postProcessEnglish(result: Phonemes, locale: 'en-us' | 'en'): Phonemes {
  let out = replacePhonemes(result, 'kəkˈoːɹoʊ', 'kˈoʊkəɹoʊ');
  out = replacePhonemes(out, 'kəkˈɔːɹəʊ', 'kˈəʊkəɹəʊ');
  out = replacePhonemeChar(out, 'ʲ', 'j');
  out = replacePhonemeChar(out, 'r', 'ɹ');
  out = replacePhonemeChar(out, 'x', 'k');
  out = replacePhonemeChar(out, 'ɬ', 'l');
  out = replacePhonemesPattern(out, /[a-zɹː](?=hˈʌndɹɪd)/g, (match) => `${match} `);
  out = replacePhonemesPattern(out, / z(?=[;:,.!?¡¿—…"«»“”]|$)/g, () => 'z');
  if (locale === 'en-us') {
    out = replacePhonemesPattern(out, /(?<=nˈaɪn)ti(?!ː)/g, () => 'di');
  }
  return out;
}

/**
 * eSpeak IPA → misaki's phoneme alphabet, which Kitten TTS's English model was trained on.
 *
 * The rules are misaki's own `EspeakFallback.E2M` table (misaki 0.9.4 `espeak.py`, Apache-2.0,
 * https://github.com/hexgrad/misaki) — the mapping the Kitten training data went through for the
 * words its lexicon lacked — applied without eSpeak's tie character: our phonemizer prints
 * diphthongs as plain letter pairs, and each word is phonemized on its own, so a pair never spans
 * two words. Longest sequences first, as misaki sorts them.
 *
 * Measured on a 30-sentence corpus (Whisper-small): raw eSpeak IPA gives 20.6% WER with Kitten,
 * this mapping 1.2%, the same as the vendor's lexicon + neural G2P pipeline.
 */
const MISAKI_E2M: ReadonlyArray<readonly [string, string]> = (
  [
    ['ʔˌn\u0329', 'ʔn'],
    ['ʔn\u0329', 'ʔn'],
    ['aɪ', 'I'],
    ['aʊ', 'W'],
    ['dʒ', 'ʤ'],
    ['eɪ', 'A'],
    ['e', 'A'],
    ['tʃ', 'ʧ'],
    ['ɔɪ', 'Y'],
    ['əl', 'ᵊl'],
    ['ʲo', 'jo'],
    ['ʲə', 'jə'],
    ['ʲ', ''],
    ['ɚ', 'əɹ'],
    ['r', 'ɹ'],
    ['x', 'k'],
    ['ç', 'k'],
    ['ɐ', 'ə'],
    ['ɬ', 'l'],
    ['\u0303', ''],
  ] as const
)
  .map(([from, to]) => [from, to] as const)
  .sort((a, b) => Array.from(b[0]).length - Array.from(a[0]).length);

/** American-English replacements misaki applies after the table (`british=False`). */
const MISAKI_US_AFTER: ReadonlyArray<readonly [string, string]> = [
  ['oʊ', 'O'],
  ['ɜːɹ', 'ɜɹ'],
  ['ɜː', 'ɜɹ'],
  ['ɪə', 'iə'],
  ['ː', ''],
  ['o', 'ɔ'],
  ['ɾ', 'T'],
  ['ʔ', 't'],
];

/** Converts kokoro-js-style eSpeak output to misaki symbols, keeping the word map. */
export function toMisakiPhonemes(result: Phonemes): Phonemes {
  let out = result;
  for (const [from, to] of MISAKI_E2M) out = replacePhonemes(out, from, to);
  // A syllabic consonant becomes schwa + consonant (`n̩` → `ᵊn`).
  out = replacePhonemesPattern(out, /(\S)\u0329/gu, (match) => `ᵊ${match.slice(0, -1)}`);
  for (const [from, to] of MISAKI_US_AFTER) out = replacePhonemes(out, from, to);
  return out;
}

/**
 * Phonemizes English text, returning misaki-alphabet phonemes plus the source word spans they map
 * to. Kitten's English voices are American, so the eSpeak voice is always `en-us`.
 */
export async function phonemizeEnglish(text: string): Promise<Phonemes> {
  const normalized = normalizeEnglishText(text);
  const result = await phonemizeNormalized(normalized, {
    phonemize: (chunk) => phonemize(chunk, 'en-us'),
  });
  return toMisakiPhonemes(postProcessEnglish(result, 'en-us'));
}
