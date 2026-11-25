/**
 * Language support is data, not code: each language declares its locale, the locale used to split
 * sentences, the phonemizer locale, the curated voice list (with the labels and descriptions shown in the
 * UI) and the voices hidden behind "More voices".
 *
 * Only English and Spanish are supported in v1. See docs/PRD.md "Languages and voices".
 */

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

/**
 * Kitten TTS 2 nano voices (KittenML/kitten-tts-2-nano `config.json`, pinned revision), in the
 * vendor's order. English voices are American English.
 */
const EN_VOICES: readonly VoiceInfo[] = [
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

const ES_VOICES: readonly VoiceInfo[] = [
  voice('sofia', 'es', 'Sofia', 'Female voice', 'female', 'ES'),
  voice('elena', 'es', 'Elena', 'Female voice', 'female', 'ES'),
  voice('pablo', 'es', 'Pablo', 'Male voice', 'male', 'ES'),
  voice('mateo', 'es', 'Mateo', 'Male voice', 'male', 'ES'),
];

export const LANGUAGES: Record<Lang, LanguageInfo> = {
  en: {
    lang: 'en',
    label: 'English',
    locale: 'en',
    splitterLocale: 'en',
    phonemizerLocale: 'en-us',
    defaultVoice: 'eleanor',
    curatedVoices: EN_VOICES.map((v) => v.id),
    hiddenVoices: [],
    voices: EN_VOICES,
  },
  es: {
    lang: 'es',
    label: 'Spanish',
    locale: 'es',
    splitterLocale: 'es',
    phonemizerLocale: 'es',
    defaultVoice: 'sofia',
    curatedVoices: ES_VOICES.map((v) => v.id),
    hiddenVoices: [],
    voices: ES_VOICES,
  },
};

export function isLang(value: unknown): value is Lang {
  return value === 'en' || value === 'es';
}

export function getLanguage(lang: Lang): LanguageInfo {
  return LANGUAGES[lang];
}

/** Voices shown before "More voices", in curated order, never including hidden voices. */
export function curatedVoices(lang: Lang): VoiceInfo[] {
  const info = LANGUAGES[lang];
  return info.curatedVoices
    .map((id) => getVoice(id))
    .filter((v): v is VoiceInfo => v !== undefined && v.lang === lang && !v.hidden);
}

/** Non-curated, non-hidden voices of a language ("More voices"). */
export function moreVoices(lang: Lang): VoiceInfo[] {
  return LANGUAGES[lang].voices.filter((v) => !v.curated && !v.hidden);
}

/** Every voice offered in the picker, curated first. */
export function selectableVoices(lang: Lang): VoiceInfo[] {
  return [...curatedVoices(lang), ...moreVoices(lang)];
}

export function getVoice(id: string): VoiceInfo | undefined {
  for (const info of Object.values(LANGUAGES)) {
    const found = info.voices.find((v) => v.id === id);
    if (found) return found;
  }
  return undefined;
}

export function defaultVoiceFor(lang: Lang): string {
  return LANGUAGES[lang].defaultVoice;
}

export function voiceSupportsLang(id: string, lang: Lang): boolean {
  const found = getVoice(id);
  return found !== undefined && found.lang === lang && !found.hidden;
}

/** Falls back to the language default for unknown, hidden or wrong-language voices. */
export function normalizeVoiceForLang(id: unknown, lang: Lang): string {
  return typeof id === 'string' && voiceSupportsLang(id, lang) ? id : defaultVoiceFor(lang);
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
