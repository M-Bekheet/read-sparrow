import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LOCAL_SETTINGS,
  DEFAULT_SYNC_SETTINGS,
  MAX_SPEED,
  MIN_SPEED,
  clampSpeed,
  effectiveSpeed,
  isEngineDevice,
  isLangOverride,
  normalizeLocalSettings,
  normalizeSyncSettings,
  resolveLang,
  resolveVoice,
} from '../src/shared/settings';

describe('settings defaults', () => {
  it('matches the storage contract', () => {
    expect(DEFAULT_SYNC_SETTINGS).toEqual({
      voiceByLang: { en: 'af_heart', es: 'ef_dora' },
      speed: 1,
      langOverride: 'auto',
      autoScroll: true,
      highlight: 'word',
      highlightColor: '#4338ca',
    });
    expect(DEFAULT_LOCAL_SETTINGS).toEqual({
      backend: 'auto',
      modelVariant: 'auto',
      gpuFailed: false,
      lastDevice: null,
      modelDownloaded: false,
      playerPosition: null,
      idleUnloadMin: 5,
      successfulSessions: 0,
      ratingPromptDone: false,
    });
  });

  it('returns defaults for empty or garbage input', () => {
    expect(normalizeSyncSettings(undefined)).toEqual(DEFAULT_SYNC_SETTINGS);
    expect(normalizeSyncSettings(null)).toEqual(DEFAULT_SYNC_SETTINGS);
    expect(normalizeSyncSettings('nope')).toEqual(DEFAULT_SYNC_SETTINGS);
    expect(normalizeSyncSettings({})).toEqual(DEFAULT_SYNC_SETTINGS);
  });

  it('merges partial sync settings and repairs invalid fields', () => {
    const normalized = normalizeSyncSettings({
      voiceByLang: { en: 'ef_dora', es: 'nope' },
      speed: 9,
      langOverride: 'fr',
      autoScroll: 'yes',
      highlight: 'blink',
      highlightColor: 'red',
    });
    expect(normalized).toEqual({
      voiceByLang: { en: 'af_heart', es: 'ef_dora' },
      speed: MAX_SPEED,
      langOverride: 'auto',
      autoScroll: true,
      highlight: 'word',
      highlightColor: '#4338ca',
    });
    expect(normalizeSyncSettings({ highlightColor: '#EAB308' }).highlightColor).toBe('#eab308');

    expect(normalizeSyncSettings({ voiceByLang: { en: 'bf_emma', es: 'em_santa' } }).voiceByLang).toEqual({
      en: 'bf_emma',
      es: 'ef_dora',
    });
  });

  it('caps the effective speed at 2× on WASM only (D4)', () => {
    expect(effectiveSpeed(3, 'webgpu')).toBe(3);
    expect(effectiveSpeed(3, 'wasm')).toBe(2);
    expect(effectiveSpeed(1.5, 'wasm')).toBe(1.5);
    expect(effectiveSpeed(9, 'none')).toBe(MAX_SPEED);
  });

  it('keeps only known idle-unload choices', () => {
    expect(normalizeLocalSettings({ idleUnloadMin: 0 }).idleUnloadMin).toBe(0);
    expect(normalizeLocalSettings({ idleUnloadMin: 15 }).idleUnloadMin).toBe(15);
    expect(normalizeLocalSettings({ idleUnloadMin: 7 }).idleUnloadMin).toBe(5);
  });

  it('clamps speed to the 0.5–3.0 range in 0.1 steps', () => {
    expect(clampSpeed(1)).toBe(1);
    expect(clampSpeed(0.1)).toBe(MIN_SPEED);
    expect(clampSpeed(3)).toBe(MAX_SPEED);
    expect(clampSpeed(1.04)).toBe(1);
    expect(clampSpeed(0.86)).toBe(0.9);
    expect(clampSpeed(Number.NaN)).toBe(1);
    expect(clampSpeed(Number.POSITIVE_INFINITY)).toBe(1);
  });

  it('normalizes local settings and player position', () => {
    expect(normalizeLocalSettings({ backend: 'wasm', modelVariant: 'fp32', modelDownloaded: true })).toEqual({
      backend: 'wasm',
      modelVariant: 'fp32',
      gpuFailed: false,
      lastDevice: null,
      modelDownloaded: true,
      playerPosition: null,
      idleUnloadMin: 5,
      successfulSessions: 0,
      ratingPromptDone: false,
    });
    expect(normalizeLocalSettings({ backend: 'cpu', modelVariant: 'fp16' })).toMatchObject({
      backend: 'auto',
      modelVariant: 'auto',
    });
    expect(normalizeLocalSettings({ gpuFailed: 'yes', lastDevice: 'npu' })).toMatchObject({
      gpuFailed: false,
      lastDevice: null,
    });
    expect(normalizeLocalSettings({ playerPosition: { x: 12, y: 8 } }).playerPosition).toEqual({ x: 12, y: 8 });
    expect(normalizeLocalSettings({ playerPosition: { x: 'left', y: 8 } }).playerPosition).toBeNull();
    expect(normalizeLocalSettings({ playerPosition: { x: Number.NaN, y: 0 } }).playerPosition).toBeNull();
  });

  it('narrows overrides and engine preferences', () => {
    expect(isLangOverride('auto')).toBe(true);
    expect(isLangOverride('es')).toBe(true);
    expect(isLangOverride('fr')).toBe(false);
    expect(isEngineDevice('webgpu')).toBe(true);
    expect(isEngineDevice('wasm')).toBe(true);
    expect(isEngineDevice('gpu')).toBe(false);
  });
});

describe('setting resolution', () => {
  it('resolves the language override', () => {
    expect(resolveLang('auto', 'es')).toBe('es');
    expect(resolveLang('auto', 'en')).toBe('en');
    expect(resolveLang('en', 'es')).toBe('en');
    expect(resolveLang('es', 'en')).toBe('es');
  });

  it('resolves a voice per language, falling back to the default', () => {
    const settings = { ...DEFAULT_SYNC_SETTINGS, voiceByLang: { en: 'bf_emma', es: 'bogus' } };
    expect(resolveVoice(settings, 'en')).toBe('bf_emma');
    expect(resolveVoice(settings, 'es')).toBe('ef_dora');
  });
});
