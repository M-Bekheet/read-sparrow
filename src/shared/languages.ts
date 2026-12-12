/**
 * Language support is data, not code: each language declares its locale, the locale used to split
 * sentences, the phonemizer locale, the curated voice list (with the labels and descriptions shown in the
 * UI) and the voices hidden behind "More voices".
 *
 * Only English and Spanish are supported in v1. See docs/PRD.md "Languages and voices".
 */

import type { ModelVariant } from '../engine/download';

export const SUPPORTED_LANGS = ['en', 'es'] as const;

export type Lang = (typeof SUPPORTED_LANGS)[number];

export type VoiceGender = 'female' | 'male';

export type VoiceAccent = 'US' | 'ES';

/** eSpeak NG locale names used by the engine's phonemizers. */
export type PhonemizerLocale = 'en-us' | 'es';

export interface VoiceInfo {
  /** Kitten TTS voice key (the array name inside `voices_<lang>.npz`). */
  id: string;
  lang: Lang;
  /** Human label shown in the voice picker, e.g. "Eleanor". */
  label: string;
  /** Upstream description, e.g. "Somber historian". */
  description: string;
  gender: VoiceGender;
  accent: VoiceAccent;
  /** Curated voices are shown first; the rest live under "More voices". */
  curated: boolean;
  /** Hidden voices are never offered in the picker. */
  hidden: boolean;
}

export interface LanguageInfo {
  lang: Lang;
  /** Human label, e.g. "English". */
  label: string;
  /** BCP-47 locale for page language matching and UI. */
  locale: string;
  /** Locale handed to `Intl.Segmenter` when splitting sentences. */
  splitterLocale: string;
  /** eSpeak NG locale of the language's phonemizer. */
  phonemizerLocale: PhonemizerLocale;
  /** Voice id remembered for this language until the user picks another one. */
  defaultVoice: string;
  /** Voice ids shown before "More voices". */
  curatedVoices: readonly string[];
  /** Voice ids that exist but must never be offered. */
  hiddenVoices: readonly string[];
  /** Every voice of this language, curated and otherwise. */
  voices: readonly VoiceInfo[];
}

function voice(
  id: string,
  lang: Lang,
  label: string,
  description: string,
  gender: VoiceGender,
  accent: VoiceAccent,
  curated = true,
): VoiceInfo {
  return { id, lang, label, description, gender, accent, curated, hidden: false };
}

/** Voices of the nano pack (KittenML/kitten-tts-2-nano `config.json`, pinned revision), in the vendor's order. */
const NANO_EN_VOICES: readonly VoiceInfo[] = [
  voice('eleanor', 'en', 'Eleanor', 'Somber historian', 'female', 'US'),
  voice('martha', 'en', 'Martha', 'Weathered radio journalist', 'female', 'US'),
  voice('serena', 'en', 'Serena', 'Gentle yoga instructor', 'female', 'US'),
  voice('iris', 'en', 'Iris', 'Hushed museum guide', 'female', 'US'),
  voice('grace', 'en', 'Grace', 'Soothing nurse', 'female', 'US'),
  voice('edith', 'en', 'Edith', 'Elderly grandmother, soft', 'female', 'US'),
  voice('otis', 'en', 'Otis', 'Rumbling blues musician', 'male', 'US'),
  voice('vincent', 'en', 'Vincent', 'Hushed museum guide', 'male', 'US'),
  voice('max', 'en', 'Max', 'Energetic sports announcer', 'male', 'US'),
  voice('danny', 'en', 'Danny', 'Cheerful podcast host', 'male', 'US'),
];

const NANO_ES_VOICES: readonly VoiceInfo[] = [
  voice('sofia', 'es', 'Sofia', 'Female voice', 'female', 'ES'),
  voice('elena', 'es', 'Elena', 'Female voice', 'female', 'ES'),
  voice('pablo', 'es', 'Pablo', 'Male voice', 'male', 'ES'),
  voice('mateo', 'es', 'Mateo', 'Male voice', 'male', 'ES'),
];

/** Mini adds Diana to the English voices. */
const MINI_EN_VOICES: readonly VoiceInfo[] = [
  ...NANO_EN_VOICES.slice(0, 6),
  voice('diana', 'en', 'Diana', 'Stern military officer', 'female', 'US'),
  ...NANO_EN_VOICES.slice(6),
];

/**
 * Mini's `voices_es.npz` holds four Spanish voices plus nine of the English voices (cross-lingual:
 * they speak Spanish with their own timbre). Only the Spanish four are curated.
 */
const MINI_ES_VOICES: readonly VoiceInfo[] = [
  voice('lucia', 'es', 'Lucia', 'Female voice', 'female', 'ES'),
  voice('carmen', 'es', 'Carmen', 'Female voice', 'female', 'ES'),
  voice('javier', 'es', 'Javier', 'Male voice', 'male', 'ES'),
  voice('diego', 'es', 'Diego', 'Male voice', 'male', 'ES'),
  voice('eleanor', 'es', 'Eleanor', 'Somber historian', 'female', 'ES', false),
  voice('martha', 'es', 'Martha', 'Weathered radio journalist', 'female', 'ES', false),
  voice('serena', 'es', 'Serena', 'Gentle yoga instructor', 'female', 'ES', false),
  voice('iris', 'es', 'Iris', 'Hushed museum guide', 'female', 'ES', false),
  voice('grace', 'es', 'Grace', 'Soothing nurse', 'female', 'ES', false),
  voice('edith', 'es', 'Edith', 'Elderly grandmother, soft', 'female', 'ES', false),
  voice('diana', 'es', 'Diana', 'Stern military officer', 'female', 'ES', false),
  voice('otis', 'es', 'Otis', 'Rumbling blues musician', 'male', 'ES', false),
  voice('vincent', 'es', 'Vincent', 'Hushed museum guide', 'male', 'ES', false),
];

interface VoiceCatalog {
  defaultVoice: string;
  voices: readonly VoiceInfo[];
}

/** Every voice of every pack and language. A voice id can appear in both languages of the mini pack. */
const VOICE_CATALOGS: Record<ModelVariant, Record<Lang, VoiceCatalog>> = {
  nano: {
    en: { defaultVoice: 'eleanor', voices: NANO_EN_VOICES },
    es: { defaultVoice: 'sofia', voices: NANO_ES_VOICES },
  },
  mini: {
    en: { defaultVoice: 'eleanor', voices: MINI_EN_VOICES },
    es: { defaultVoice: 'lucia', voices: MINI_ES_VOICES },
  },
};

/** Language data with the nano pack's voices (the default pack); see the `variant` parameters below. */
export const LANGUAGES: Record<Lang, LanguageInfo> = {
  en: {
    lang: 'en',
    label: 'English',
    locale: 'en',
    splitterLocale: 'en',
    phonemizerLocale: 'en-us',
    defaultVoice: 'eleanor',
    curatedVoices: NANO_EN_VOICES.map((v) => v.id),
    hiddenVoices: [],
    voices: NANO_EN_VOICES,
  },
  es: {
    lang: 'es',
    label: 'Spanish',
    locale: 'es',
    splitterLocale: 'es',
    phonemizerLocale: 'es',
    defaultVoice: 'sofia',
    curatedVoices: NANO_ES_VOICES.map((v) => v.id),
    hiddenVoices: [],
    voices: NANO_ES_VOICES,
  },
};

export function isLang(value: unknown): value is Lang {
  return value === 'en' || value === 'es';
}

export function getLanguage(lang: Lang): LanguageInfo {
  return LANGUAGES[lang];
}

function catalog(lang: Lang, variant: ModelVariant): VoiceCatalog {
  return VOICE_CATALOGS[variant][lang];
}

/** Voices shown before "More voices", in catalog order, never including hidden voices. */
export function curatedVoices(lang: Lang, variant: ModelVariant = 'nano'): VoiceInfo[] {
  return catalog(lang, variant).voices.filter((v) => v.curated && !v.hidden);
}

/** Non-curated, non-hidden voices of a language ("More voices"). */
export function moreVoices(lang: Lang, variant: ModelVariant = 'nano'): VoiceInfo[] {
  return catalog(lang, variant).voices.filter((v) => !v.curated && !v.hidden);
}

/** Every voice offered in the picker, curated first. */
export function selectableVoices(lang: Lang, variant: ModelVariant = 'nano'): VoiceInfo[] {
  return [...curatedVoices(lang, variant), ...moreVoices(lang, variant)];
}

/**
 * Looks a voice up in a pack's catalog. With `lang` only that language is searched; without it
 * English is searched first, then Spanish (a mini voice such as `eleanor` exists in both).
 */
export function getVoice(id: string, variant: ModelVariant = 'nano', lang?: Lang): VoiceInfo | undefined {
  const langs: readonly Lang[] = lang === undefined ? SUPPORTED_LANGS : [lang];
  for (const candidate of langs) {
    const found = catalog(candidate, variant).voices.find((v) => v.id === id);
    if (found) return found;
  }
  return undefined;
}

export function defaultVoiceFor(lang: Lang, variant: ModelVariant = 'nano'): string {
  return catalog(lang, variant).defaultVoice;
}

export function voiceSupportsLang(id: string, lang: Lang, variant: ModelVariant = 'nano'): boolean {
  const found = getVoice(id, variant, lang);
  return found !== undefined && !found.hidden;
}

/** Falls back to the pack's language default for unknown, hidden or wrong-language voices. */
export function normalizeVoiceForLang(id: unknown, lang: Lang, variant: ModelVariant = 'nano'): string {
  return typeof id === 'string' && voiceSupportsLang(id, lang, variant) ? id : defaultVoiceFor(lang, variant);
}

/**
 * Maps a BCP-47 tag (`es-MX`, `en-US`, `fr`) to a supported language. Unsupported tags fall back to
 * English, matching PRD LG-4 (read with the default language rather than failing).
 */
export function detectLangFromTag(tag: string | null | undefined): Lang {
  if (!tag) return 'en';
  const normalized = tag.trim().toLowerCase();
  if (normalized === 'es' || normalized.startsWith('es-') || normalized.startsWith('es_')) return 'es';
  return 'en';
}

export function isLangTagSupported(tag: string | null | undefined): boolean {
  if (!tag) return false;
  const normalized = tag.trim().toLowerCase();
  return normalized === 'en' || normalized.startsWith('en-') || normalized === 'es' || normalized.startsWith('es-');
}

/** The sentence the voice previews read (Settings and the player's voice menu). */
export function previewSampleText(lang: Lang): string {
  return lang === 'es'
    ? 'Read Sparrow lee artículos y documentos en voz alta en tu ordenador.'
    : 'Read Sparrow reads articles and PDFs aloud on your own computer.';
}
