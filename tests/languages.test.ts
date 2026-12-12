import { describe, expect, it } from 'vitest';
import {
  LANGUAGES,
  SUPPORTED_LANGS,
  curatedVoices,
  defaultVoiceFor,
  detectLangFromTag,
  getVoice,
  isLang,
  isLangTagSupported,
  moreVoices,
  normalizeVoiceForLang,
  selectableVoices,
  voiceSupportsLang,
} from '../src/shared/languages';

describe('language data', () => {
  it('supports exactly English and Spanish', () => {
    expect(SUPPORTED_LANGS).toEqual(['en', 'es']);
    expect(Object.keys(LANGUAGES).sort()).toEqual(['en', 'es']);
  });

  it('has unique voice ids across all languages', () => {
    const ids = Object.values(LANGUAGES).flatMap((info) => info.voices.map((voice) => voice.id));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('keeps every voice tagged with its owning language', () => {
    for (const [lang, info] of Object.entries(LANGUAGES)) {
      for (const voice of info.voices) {
        expect(voice.lang).toBe(lang);
        expect(getVoice(voice.id)).toBe(voice);
      }
    }
  });

  it('has valid curated and hidden voice lists', () => {
    for (const info of Object.values(LANGUAGES)) {
      for (const id of info.curatedVoices) {
        const voice = getVoice(id);
        expect(voice, id).toBeDefined();
        expect(voice?.lang).toBe(info.lang);
        expect(voice?.curated).toBe(true);
        expect(voice?.hidden).toBe(false);
      }
      for (const id of info.hiddenVoices) {
        const voice = getVoice(id);
        expect(voice, id).toBeDefined();
        expect(voice?.hidden).toBe(true);
      }
    }
  });

  it('uses the vendor defaults (Eleanor, Sofia), both selectable', () => {
    expect(defaultVoiceFor('en')).toBe('eleanor');
    expect(defaultVoiceFor('es')).toBe('sofia');
    expect(voiceSupportsLang('eleanor', 'en')).toBe(true);
    expect(voiceSupportsLang('sofia', 'es')).toBe(true);
  });

  it('offers every Kitten voice: 10 English, 4 Spanish, in the vendor order', () => {
    expect(curatedVoices('en').map((voice) => voice.id)).toEqual([
      'eleanor',
      'martha',
      'serena',
      'iris',
      'grace',
      'edith',
      'otis',
      'vincent',
      'max',
      'danny',
    ]);
    expect(curatedVoices('es').map((voice) => voice.id)).toEqual(['sofia', 'elena', 'pablo', 'mateo']);
    expect(moreVoices('en')).toEqual([]);
    expect(selectableVoices('es')).toHaveLength(4);
  });

  it('repairs unknown and wrong-language voice ids', () => {
    expect(normalizeVoiceForLang('martha', 'en')).toBe('martha');
    expect(normalizeVoiceForLang('sofia', 'en')).toBe('eleanor');
    expect(normalizeVoiceForLang('eleanor', 'es')).toBe('sofia');
    // Ids that are not Kitten voices fall back to the defaults.
    expect(normalizeVoiceForLang('af_heart', 'en')).toBe('eleanor');
    expect(normalizeVoiceForLang('ef_dora', 'es')).toBe('sofia');
    expect(normalizeVoiceForLang(42, 'es')).toBe('sofia');
  });

  it('detects supported languages from BCP-47 tags', () => {
    expect(detectLangFromTag('es')).toBe('es');
    expect(detectLangFromTag('es-MX')).toBe('es');
    expect(detectLangFromTag('ES_es')).toBe('es');
    expect(detectLangFromTag('en-GB')).toBe('en');
    expect(detectLangFromTag('fr-FR')).toBe('en');
    expect(detectLangFromTag('')).toBe('en');
    expect(detectLangFromTag(null)).toBe('en');
    expect(detectLangFromTag(undefined)).toBe('en');
  });

  it('knows which tags are supported', () => {
    expect(isLangTagSupported('en-US')).toBe(true);
    expect(isLangTagSupported('es-419')).toBe(true);
    expect(isLangTagSupported('de')).toBe(false);
    expect(isLangTagSupported(null)).toBe(false);
  });

  it('narrows language values', () => {
    expect(isLang('en')).toBe(true);
    expect(isLang('es')).toBe(true);
    expect(isLang('fr')).toBe(false);
    expect(isLang(undefined)).toBe(false);
  });
});

describe('per-model voice catalogs', () => {
  const ids = (voices: { id: string }[]): string[] => voices.map((voice) => voice.id);

  it('nano keeps 10 English and 4 Spanish voices, the same as before', () => {
    expect(selectableVoices('en', 'nano')).toHaveLength(10);
    expect(selectableVoices('es', 'nano')).toHaveLength(4);
    expect(ids(curatedVoices('en'))).toEqual(ids(curatedVoices('en', 'nano')));
    expect(defaultVoiceFor('en', 'nano')).toBe('eleanor');
    expect(defaultVoiceFor('es', 'nano')).toBe('sofia');
    expect(moreVoices('es', 'nano')).toEqual([]);
  });

  it("mini has 11 English voices (nano's ten plus Diana), default eleanor", () => {
    expect(ids(curatedVoices('en', 'mini'))).toEqual([
      'eleanor', 'martha', 'serena', 'iris', 'grace', 'edith', 'diana', 'otis', 'vincent', 'max', 'danny',
    ]);
    expect(moreVoices('en', 'mini')).toEqual([]);
    expect(defaultVoiceFor('en', 'mini')).toBe('eleanor');
    expect(getVoice('diana', 'mini', 'en')).toMatchObject({ label: 'Diana', description: 'Stern military officer', gender: 'female', accent: 'US' });
  });

  it('mini Spanish: four curated voices and nine cross-lingual ones under "More voices"', () => {
    expect(ids(curatedVoices('es', 'mini'))).toEqual(['lucia', 'carmen', 'javier', 'diego']);
    expect(ids(moreVoices('es', 'mini'))).toEqual([
      'eleanor', 'martha', 'serena', 'iris', 'grace', 'edith', 'diana', 'otis', 'vincent',
    ]);
    expect(selectableVoices('es', 'mini')).toHaveLength(13);
    expect(defaultVoiceFor('es', 'mini')).toBe('lucia');
    for (const voice of moreVoices('es', 'mini')) {
      expect(voice).toMatchObject({ lang: 'es', accent: 'ES', curated: false, hidden: false });
    }
    expect(getVoice('javier', 'mini', 'es')).toMatchObject({ gender: 'male', description: 'Male voice', accent: 'ES' });
  });

  it("maps a stored voice of one model to the other model's default", () => {
    expect(normalizeVoiceForLang('sofia', 'es', 'mini')).toBe('lucia');
    expect(normalizeVoiceForLang('lucia', 'es', 'nano')).toBe('sofia');
    expect(normalizeVoiceForLang('diana', 'en', 'nano')).toBe('eleanor');
    expect(normalizeVoiceForLang('diana', 'en', 'mini')).toBe('diana');
    expect(normalizeVoiceForLang('diana', 'es', 'mini')).toBe('diana');
    expect(normalizeVoiceForLang('max', 'es', 'mini')).toBe('lucia');
    expect(normalizeVoiceForLang('eleanor', 'es', 'nano')).toBe('sofia');
  });

  it('getVoice disambiguates by language and searches English first without one', () => {
    expect(getVoice('eleanor', 'mini', 'en')?.lang).toBe('en');
    expect(getVoice('eleanor', 'mini', 'es')?.lang).toBe('es');
    expect(getVoice('eleanor', 'mini')?.lang).toBe('en');
    expect(getVoice('lucia', 'mini')?.lang).toBe('es');
    expect(getVoice('lucia', 'mini', 'en')).toBeUndefined();
    expect(getVoice('lucia')).toBeUndefined();
    expect(getVoice('sofia')?.lang).toBe('es');
    expect(getVoice('sofia', 'mini')).toBeUndefined();
  });

  it('voiceSupportsLang depends on the model', () => {
    expect(voiceSupportsLang('eleanor', 'es', 'mini')).toBe(true);
    expect(voiceSupportsLang('eleanor', 'es', 'nano')).toBe(false);
    expect(voiceSupportsLang('lucia', 'es', 'mini')).toBe(true);
    expect(voiceSupportsLang('lucia', 'es')).toBe(false);
  });
});
