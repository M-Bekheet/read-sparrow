/**
 * Deterministic English vs Spanish text detection (LG-2, LG-4, AC-LG-2).
 *
 * Deliberately small and dependency-free: weighted stopword hits plus unambiguous Spanish signals
 * (`ñ`, `¿`, `¡`, accented vowels) and English contractions. It is not a general language
 * classifier — anything that is neither English nor Spanish falls back to the page's declared
 * language, and finally to English, with an "unsupported" flag for the LG-4 notice.
 */

import {
  detectLangFromTag,
  isLangTagSupported,
  type Lang,
} from '../../shared/languages';
import type {
  DetectedLang,
  LanguageSource,
  PageLanguageInfo,
  TextLanguageResult,
} from './types';

const EN_STOPWORDS = new Set(
  (
    'the and of to in is that it for on with as was be this are at by have from not but ' +
    'they you we he she his her their which will would can has had an or if when what there ' +
    'been more all one so up out about who whom whose why how do does did were these those ' +
    'then than also just into over after before between through during without under again ' +
    'only very our your its i me my us am'
  ).split(' '),
);

const ES_STOPWORDS = new Set(
  (
    'el la los las un una unos unas de del al en y o que es son era eran fue ser está están ' +
    'estoy hay ha han he has con por para sin sobre entre desde hasta cuando donde quien ' +
    'quienes cual cuales como pero sino más menos muy también ya aún así porque pues si no ni ' +
    'se su sus le les lo me te nos os mi mis tu tus nuestro nuestra nuestros nuestras este ' +
    'esta estos estas ese esa esos esas aquel aquella todo toda todos todas otro otra otros ' +
    'otras mismo misma tanto tanta tan mucho mucha muchos muchas poco poca pocos pocas qué ' +
    'cómo cuál quién dónde cuándo cuánto'
  ).split(' '),
);

/**
 * Distinctive function words of other Latin-script languages. Used only to return `other` when
 * they dominate a sample; a French page must not be read with a Spanish voice.
 */
const FOREIGN_STOPWORDS = new Set(
  (
    'des une est dans pour avec pas du au aux ce cette nous vous ils elles sont être avoir ' +
    'mais tout comme bien très été où et ' +
    'und ist nicht mit von zu eine auf für sich auch der das dem ' +
    'il gli della delle degli che non sono nel nella alla ' +
    'não uma com ' +
    'het een van niet voor'
  ).split(' '),
);

const ES_SIGNAL_RE = /[ñ¿¡áéíóúü]/giu;
const EN_CONTRACTION_RE = /['’](?:s|t|re|ve|ll|d|m)\b/giu;
const WORD_RE = /[\p{L}\p{M}]+/gu;
const LATIN_WORD_RE = /^[\p{Script=Latin}\p{M}]+$/u;
const NON_LATIN_CHAR_RE = /[^\p{Script=Latin}\p{M}\p{N}\p{P}\p{S}\s]/gu;

/** Confidence needed before text detection overrides a supported `lang` attribute. */
const CONFIDENT_PAGE = 0.25;
/** Stricter bar for changing the language of a single block. */
const CONFIDENT_BLOCK = 0.4;
const BLOCK_MIN_WORDS = 8;

function countMatches(regex: RegExp, input: string): number {
  const matches = input.match(regex);
  return matches === null ? 0 : matches.length;
}

/**
 * Scores a text sample as English, Spanish or other. Confidence is the normalized margin between
 * the two scores; 0 means "no evidence". Very short strings therefore stay low-confidence and
 * callers keep the page language.
 */
export function detectTextLanguage(input: string): TextLanguageResult {
  const sample = input.length > 20_000 ? input.slice(0, 20_000) : input;
  const words = [...sample.matchAll(WORD_RE)].map((match) => match[0]);
  const wordCount = words.length;

  if (wordCount === 0) {
    return { lang: 'en', confidence: 0, scores: { en: 0, es: 0 }, words: 0 };
  }

  let enHits = 0;
  let esHits = 0;
  let foreignHits = 0;
  let nonLatinWords = 0;
  for (const word of words) {
    const lowered = word.toLocaleLowerCase('en');
    if (EN_STOPWORDS.has(lowered)) enHits += 1;
    if (ES_STOPWORDS.has(lowered)) esHits += 1;
    if (FOREIGN_STOPWORDS.has(lowered)) foreignHits += 1;
    if (!LATIN_WORD_RE.test(word)) nonLatinWords += 1;
  }

  const esSignals = Math.min(countMatches(ES_SIGNAL_RE, sample), 12);
  const enContractions = Math.min(countMatches(EN_CONTRACTION_RE, sample), 8);
  const enScore = enHits + 0.5 * enContractions;
  const esScore = esHits + 0.35 * esSignals;

  const nonLatinChars = countMatches(NON_LATIN_CHAR_RE, sample);
  const looksNonLatin =
    wordCount >= 2 &&
    (nonLatinWords >= Math.max(2, Math.floor(wordCount * 0.4)) ||
      nonLatinChars >= Math.max(4, Math.floor(sample.length * 0.3)));

  if (looksNonLatin) {
    return {
      lang: 'other',
      confidence: 0.8,
      scores: { en: enScore, es: esScore },
      words: wordCount,
    };
  }

  // A clear majority of French/German/Italian/Portuguese/Dutch function words means this is
  // neither of our languages; do not guess Spanish from a few shared-looking words.
  if (foreignHits >= 2 && foreignHits > (enHits + esHits) * 1.5) {
    return {
      lang: 'other',
      confidence: Math.min(0.85, 0.35 + foreignHits * 0.08),
      scores: { en: enScore, es: esScore },
      words: wordCount,
    };
  }

  const total = enScore + esScore;
  if (total === 0) {
    return {
      lang: wordCount >= 20 ? 'other' : 'en',
      confidence: 0,
      scores: { en: 0, es: 0 },
      words: wordCount,
    };
  }

  const diff = enScore - esScore;
  const lang: Lang = diff >= 0 ? 'en' : 'es';
  const confidence = Math.min(1, Math.abs(diff) / (total + 1));
  return { lang, confidence, scores: { en: enScore, es: esScore }, words: wordCount };
}

/**
 * Resolves the page language from `<html lang>` and the extracted text. A confident text result
 * wins over the attribute so a Spanish article wrongly marked `lang="en"` is still read in
 * Spanish (AC-LG-2).
 */
export function detectPageLanguage(document: Document, sampleText: string): PageLanguageInfo {
  const rawTag = document.documentElement?.getAttribute('lang') ?? null;
  const tag = rawTag !== null && rawTag.trim().length > 0 ? rawTag.trim() : null;
  const tagLang: DetectedLang | null =
    tag === null ? null : isLangTagSupported(tag) ? detectLangFromTag(tag) : 'other';

  const text = detectTextLanguage(sampleText);
  const textLang = text.lang;
  const textConfident =
    (textLang === 'en' || textLang === 'es') && text.confidence >= CONFIDENT_PAGE;

  if (textConfident && (textLang === 'en' || textLang === 'es')) {
    return {
      lang: textLang,
      detected: textLang,
      confidence: text.confidence,
      source: 'text',
      tag,
      unsupported: false,
    };
  }

  if (tagLang === 'en' || tagLang === 'es') {
    return {
      lang: tagLang,
      detected: tagLang,
      confidence: text.confidence,
      source: 'attribute',
      tag,
      unsupported: false,
    };
  }

  if (text.lang === 'en' || text.lang === 'es') {
    return {
      lang: text.lang,
      detected: text.lang,
      confidence: text.confidence,
      source: 'text',
      tag,
      unsupported: false,
    };
  }

  // Neither the attribute nor the text gives a supported language: LG-4 says read with the
  // user's default (English) and show the notice once.
  return {
    lang: 'en',
    detected: 'other',
    confidence: text.confidence,
    source: 'fallback',
    tag,
    unsupported: true,
  };
}

export type BlockLanguageSource = LanguageSource | 'page';

export interface BlockLanguageInfo {
  lang: Lang;
  detected: DetectedLang;
  confidence: number;
  /** `attribute` when the block's own/lang ancestor tag decided it, `text` when the paragraph did. */
  source: BlockLanguageSource;
  /** Raw nearest `lang` attribute, if any. */
  tag: string | null;
  /** True when the tag named an unsupported language and the page language was used instead. */
  unsupported: boolean;
}

/**
 * Resolves one block's language. A block's own `lang` attribute wins unless its text is
 * confidently in the other supported language (a mislabeled quote); without an attribute, only a
 * confident paragraph-level detection may differ from the page.
 */
export function resolveBlockLanguage(
  text: string,
  langTag: string | null,
  page: PageLanguageInfo,
): BlockLanguageInfo {
  const tag = langTag !== null && langTag.trim().length > 0 ? langTag.trim() : null;
  const tagLang: DetectedLang | null =
    tag === null ? null : isLangTagSupported(tag) ? detectLangFromTag(tag) : 'other';

  const textResult = detectTextLanguage(text);
  const textLang = textResult.lang;
  const confidentText =
    (textLang === 'en' || textLang === 'es') &&
    textResult.confidence >= CONFIDENT_BLOCK &&
    textResult.words >= BLOCK_MIN_WORDS;

  if (tagLang === 'en' || tagLang === 'es') {
    if (
      confidentText &&
      (textLang === 'en' || textLang === 'es') &&
      textLang !== tagLang &&
      textResult.confidence >= 0.55
    ) {
      return {
        lang: textLang,
        detected: textLang,
        confidence: textResult.confidence,
        source: 'text',
        tag,
        unsupported: false,
      };
    }
    return {
      lang: tagLang,
      detected: tagLang,
      confidence: textResult.confidence,
      source: 'attribute',
      tag,
      unsupported: false,
    };
  }

  if (confidentText && (textLang === 'en' || textLang === 'es')) {
    return {
      lang: textLang,
      detected: textLang,
      confidence: textResult.confidence,
      source: 'text',
      tag,
      unsupported: false,
    };
  }

  return {
    lang: page.lang,
    detected: page.detected,
    confidence: textResult.confidence,
    source: 'page',
    tag,
    unsupported: tagLang === 'other' || page.unsupported,
  };
}
