/**
 * Language dispatch for text → phonemes. The engine calls `phonemizeText`; everything below is
 * pure (no chrome APIs, no model) so it can be unit-tested on its own.
 */

import { phonemizerForVoice, type Lang, type PhonemizerLocale } from '../shared/languages';
import { phonemizeEnglish } from './g2p-en';
import { phonemizeSpanish } from './g2p-es';
import type { Phonemes } from './text';

/** Phonemizes `text` with the locale implied by the Kokoro voice id (English) or the language. */
export async function phonemizeText(
  text: string,
  lang: Lang,
  voice: string,
): Promise<Phonemes> {
  if (lang === 'es') return phonemizeSpanish(text);
  const locale: PhonemizerLocale = phonemizerForVoice(voice);
  return phonemizeEnglish(text, locale);
}
