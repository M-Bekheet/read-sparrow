/**
 * Language support is data, not code: each language declares its locale, the locale used to split
 * sentences, the phonemizer locale, the curated voice list (with the labels and grades shown in the
 * UI) and the voices hidden behind "More voices".
 *
 * Only English and Spanish are supported in v1. See docs/PRD.md "Languages and voices".
 */

export const SUPPORTED_LANGS = ['en', 'es'] as const;

export type Lang = (typeof SUPPORTED_LANGS)[number];

export type VoiceGender = 'female' | 'male';

export type VoiceAccent = 'US' | 'GB' | 'ES';

/** Phonemizer locale names used by the engine (eSpeak-NG style). */
export type PhonemizerLocale = 'en-us' | 'en' | 'es';

export interface VoiceInfo {
  /** Kokoro voice id, also the voice `.bin` file name. */
  id: string;
  lang: Lang;
  /** Human label shown in the voice picker, e.g. "Heart". */
  label: string;
  /** Upstream quality grade where one exists (English only). */
  grade?: string;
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
  /** Default phonemizer locale for the language. English voices refine this by id prefix. */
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
  gender: VoiceGender,
  accent: VoiceAccent,
  grade: string | undefined,
  curated: boolean,
  hidden = false,
): VoiceInfo {
  return { id, lang, label, gender, accent, grade, curated, hidden };
}

/**
 * American English voices (`a*` → en-us), from the kokoro-js voice list. Grades are the upstream
 * Kokoro v1.0 grades; curated voices keep the grades published in the PRD.
 */
const EN_US_VOICES: readonly VoiceInfo[] = [
  voice('af_heart', 'en', 'Heart', 'female', 'US', 'A', true),
  voice('af_bella', 'en', 'Bella', 'female', 'US', 'A-', true),
  voice('af_nicole', 'en', 'Nicole', 'female', 'US', 'B-', true),
  voice('am_michael', 'en', 'Michael', 'male', 'US', 'C+', true),
  voice('am_fenrir', 'en', 'Fenrir', 'male', 'US', 'C+', true),
  voice('af_alloy', 'en', 'Alloy', 'female', 'US', 'B', false),
  voice('af_aoede', 'en', 'Aoede', 'female', 'US', 'C+', false),
  voice('af_jessica', 'en', 'Jessica', 'female', 'US', 'C+', false),
  voice('af_kore', 'en', 'Kore', 'female', 'US', 'C+', false),
  voice('af_nova', 'en', 'Nova', 'female', 'US', 'C', false),
  voice('af_river', 'en', 'River', 'female', 'US', 'C', false),
  voice('af_sarah', 'en', 'Sarah', 'female', 'US', 'C+', false),
  voice('af_sky', 'en', 'Sky', 'female', 'US', 'C-', false),
  voice('am_adam', 'en', 'Adam', 'male', 'US', 'C-', false),
  voice('am_echo', 'en', 'Echo', 'male', 'US', 'C', false),
  voice('am_eric', 'en', 'Eric', 'male', 'US', 'C', false),
  voice('am_liam', 'en', 'Liam', 'male', 'US', 'C+', false),
  voice('am_onyx', 'en', 'Onyx', 'male', 'US', 'C-', false),
  voice('am_puck', 'en', 'Puck', 'male', 'US', 'C+', false),
  voice('am_santa', 'en', 'Santa', 'male', 'US', 'C-', false),
];

/** British English voices (`b*` → en). */
const EN_GB_VOICES: readonly VoiceInfo[] = [
  voice('bf_emma', 'en', 'Emma', 'female', 'GB', 'B-', true),
  voice('bm_george', 'en', 'George', 'male', 'GB', 'C', true),
  voice('bf_alice', 'en', 'Alice', 'female', 'GB', 'C', false),
  voice('bf_isabella', 'en', 'Isabella', 'female', 'GB', 'C', false),
  voice('bf_lily', 'en', 'Lily', 'female', 'GB', 'C', false),
  voice('bm_daniel', 'en', 'Daniel', 'male', 'GB', 'C', false),
  voice('bm_fable', 'en', 'Fable', 'male', 'GB', 'C', false),
  voice('bm_lewis', 'en', 'Lewis', 'male', 'GB', 'C', false),
];

/** Spanish voices. Upstream ships no grades for these; em_santa is a novelty voice. */
const ES_VOICES: readonly VoiceInfo[] = [
  voice('ef_dora', 'es', 'Dora', 'female', 'ES', undefined, true),
  voice('em_alex', 'es', 'Alex', 'male', 'ES', undefined, true),
  voice('em_santa', 'es', 'Santa', 'male', 'ES', undefined, false, true),
];

export const LANGUAGES: Record<Lang, LanguageInfo> = {
  en: {
    lang: 'en',
    label: 'English',
    locale: 'en',
    splitterLocale: 'en',
    phonemizerLocale: 'en',
    defaultVoice: 'af_heart',
    curatedVoices: ['af_heart', 'af_bella', 'af_nicole', 'am_michael', 'am_fenrir', 'bf_emma', 'bm_george'],
    hiddenVoices: [],
    voices: [...EN_US_VOICES, ...EN_GB_VOICES],
  },
  es: {
    lang: 'es',
    label: 'Spanish',
    locale: 'es',
    splitterLocale: 'es',
    phonemizerLocale: 'es',
    defaultVoice: 'ef_dora',
    curatedVoices: ['ef_dora', 'em_alex'],
    hiddenVoices: ['em_santa'],
    voices: [...ES_VOICES],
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

/** English voices use en-us for `a*` and en for `b*`; everything else is Spanish. */
export function phonemizerForVoice(voiceId: string): PhonemizerLocale {
  if (voiceId.startsWith('a')) return 'en-us';
  if (voiceId.startsWith('b')) return 'en';
  return 'es';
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
