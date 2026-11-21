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
  phonemizerForVoice,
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

  it('uses af_heart and ef_dora as defaults, both selectable', () => {
    expect(defaultVoiceFor('en')).toBe('af_heart');
    expect(defaultVoiceFor('es')).toBe('ef_dora');
    expect(voiceSupportsLang('af_heart', 'en')).toBe(true);
    expect(voiceSupportsLang('ef_dora', 'es')).toBe(true);
  });

  it('hides em_santa from the Spanish picker but keeps it in the data', () => {
    expect(getVoice('em_santa')?.hidden).toBe(true);
    expect(curatedVoices('es').map((voice) => voice.id)).toEqual(['ef_dora', 'em_alex']);
    expect(selectableVoices('es').map((voice) => voice.id)).not.toContain('em_santa');
    expect(LANGUAGES.es.voices.map((voice) => voice.id).sort()).toEqual(['ef_dora', 'em_alex', 'em_santa']);
  });

  it('lists English voices under curated first and "more voices" after', () => {
    const curated = curatedVoices('en').map((voice) => voice.id);
    const more = moreVoices('en').map((voice) => voice.id);
    expect(curated).toEqual([
      'af_heart',
      'af_bella',
      'af_nicole',
      'am_michael',
      'am_fenrir',
      'bf_emma',
      'bm_george',
    ]);
    expect(selectableVoices('en').map((voice) => voice.id)).toEqual([...curated, ...more]);
    // Full kokoro-js English list: 20 American + 8 British voices.
    expect(LANGUAGES.en.voices).toHaveLength(28);
    expect(more).toHaveLength(21);
    expect(more).not.toContain('af_heart');
  });

  it('repairs unknown, hidden and wrong-language voice ids', () => {
    expect(normalizeVoiceForLang('af_bella', 'en')).toBe('af_bella');
    expect(normalizeVoiceForLang('ef_dora', 'en')).toBe('af_heart');
    expect(normalizeVoiceForLang('af_heart', 'es')).toBe('ef_dora');
    expect(normalizeVoiceForLang('em_santa', 'es')).toBe('ef_dora');
    expect(normalizeVoiceForLang('nope', 'en')).toBe('af_heart');
    expect(normalizeVoiceForLang(42, 'es')).toBe('ef_dora');
  });

  it('maps voice prefixes to phonemizer locales', () => {
    expect(phonemizerForVoice('af_heart')).toBe('en-us');
    expect(phonemizerForVoice('am_michael')).toBe('en-us');
    expect(phonemizerForVoice('bf_emma')).toBe('en');
    expect(phonemizerForVoice('bm_george')).toBe('en');
    expect(phonemizerForVoice('ef_dora')).toBe('es');
    expect(phonemizerForVoice('em_santa')).toBe('es');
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
