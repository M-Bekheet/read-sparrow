/**
 * Language dispatch for text → phonemes. The engine calls `phonemizeText`; everything below is
 * pure (no chrome APIs, no model) so it can be unit-tested on its own.
 */

import type { Lang } from '../shared/languages';
import { phonemizeEnglish } from './g2p-en';
import { phonemizeSpanish } from './g2p-es';
import type { Phonemes } from './text';

/** Phonemizes `text` for the language's model (misaki alphabet for English, eSpeak IPA for Spanish). */
export async function phonemizeText(text: string, lang: Lang): Promise<Phonemes> {
  return lang === 'es' ? phonemizeSpanish(text) : phonemizeEnglish(text);
}
