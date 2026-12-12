import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LOCAL_SETTINGS,
  DEFAULT_SYNC_SETTINGS,
  MAX_SPEED,
  MIN_SPEED,
  clampSpeed,
  isLangOverride,
  normalizeLocalSettings,
  normalizeSyncSettings,
  resolveLang,
  resolveVoice,
} from '../src/shared/settings';

describe('settings defaults', () => {
  it('matches the storage contract', () => {
    expect(DEFAULT_SYNC_SETTINGS).toEqual({
      voiceByLang: { en: 'eleanor', es: 'sofia' },
      speed: 1,
      langOverride: 'auto',
      autoScroll: true,
      highlight: 'word',
      highlightColor: '#eab308',
    });
    expect(DEFAULT_LOCAL_SETTINGS).toEqual({
      modelDownloaded: false,
      modelVariant: 'nano',
      playerPosition: null,
      playerMinimized: false,
      bubblePosition: null,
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
      voiceByLang: { en: 'sofia', es: 'nope' },
      speed: 9,
      langOverride: 'fr',
      autoScroll: 'yes',
      highlight: 'blink',
      highlightColor: 'red',
    });
    expect(normalized).toEqual({
      voiceByLang: { en: 'eleanor', es: 'sofia' },
      speed: MAX_SPEED,
      langOverride: 'auto',
      autoScroll: true,
      highlight: 'word',
      highlightColor: '#eab308',
    });
    expect(normalizeSyncSettings({ highlightColor: '#EAB308' }).highlightColor).toBe('#eab308');

    // Unknown voice ids become the language defaults.
    expect(normalizeSyncSettings({ voiceByLang: { en: 'bf_emma', es: 'em_santa' } }).voiceByLang).toEqual({
      en: 'eleanor',
      es: 'sofia',
    });
    expect(normalizeSyncSettings({ voiceByLang: { en: 'danny', es: 'mateo' } }).voiceByLang).toEqual({
      en: 'danny',
      es: 'mateo',
    });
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
    // 1.0.x engine keys (backend, model variant, GPU failure) are dropped.
    expect(normalizeLocalSettings({ backend: 'wasm', modelVariant: 'fp32', gpuFailed: true, modelDownloaded: true })).toEqual({
      modelDownloaded: true,
      modelVariant: 'nano',
      playerPosition: null,
      playerMinimized: false,
      bubblePosition: null,
      idleUnloadMin: 5,
      successfulSessions: 0,
      ratingPromptDone: false,
    });
    expect(normalizeLocalSettings({ playerPosition: { x: 12, y: 8 } }).playerPosition).toEqual({ x: 12, y: 8 });
    expect(normalizeLocalSettings({ playerPosition: { x: 'left', y: 8 } }).playerPosition).toBeNull();
    expect(normalizeLocalSettings({ playerPosition: { x: Number.NaN, y: 0 } }).playerPosition).toBeNull();
  });

  it('normalizes the model variant: mini stays, legacy int8 and unknown values mean nano', () => {
    expect(normalizeLocalSettings({}).modelVariant).toBe('nano');
    expect(normalizeLocalSettings({ modelVariant: 'mini' }).modelVariant).toBe('mini');
    expect(normalizeLocalSettings({ modelVariant: 'nano' }).modelVariant).toBe('nano');
    expect(normalizeLocalSettings({ modelVariant: 'int8' }).modelVariant).toBe('nano');
    expect(normalizeLocalSettings({ modelVariant: 42 }).modelVariant).toBe('nano');
  });

  it('keeps a stored voice that only the other model offers, and maps it per model in resolveVoice', () => {
    const sync = normalizeSyncSettings({ voiceByLang: { en: 'diana', es: 'carmen' } });
    expect(sync.voiceByLang).toEqual({ en: 'diana', es: 'carmen' });
    expect(resolveVoice(sync, 'en', 'mini')).toBe('diana');
    expect(resolveVoice(sync, 'es', 'mini')).toBe('carmen');
    expect(resolveVoice(sync, 'en')).toBe('eleanor');
    expect(resolveVoice(sync, 'es', 'nano')).toBe('sofia');
    expect(resolveVoice(normalizeSyncSettings({}), 'es', 'mini')).toBe('lucia');
    expect(normalizeSyncSettings({ voiceByLang: { en: 'nobody', es: 'sofia' } }).voiceByLang).toEqual({ en: 'eleanor', es: 'sofia' });
  });

  it('normalizes the minimized player state and the bubble position', () => {
    const normalized = normalizeLocalSettings({
      playerMinimized: true,
      bubblePosition: { x: 900, y: 600 },
    });
    expect(normalized.playerMinimized).toBe(true);
    expect(normalized.bubblePosition).toEqual({ x: 900, y: 600 });

    // Anything but a real boolean means "not minimized"; the next session opens the bar.
    expect(normalizeLocalSettings({ playerMinimized: 'yes' }).playerMinimized).toBe(false);
    expect(normalizeLocalSettings({ playerMinimized: 1 }).playerMinimized).toBe(false);

    // Bubble positions use the same validation as the bar position.
    expect(normalizeLocalSettings({ bubblePosition: { x: 1, y: 2 } }).bubblePosition).toEqual({ x: 1, y: 2 });
    expect(normalizeLocalSettings({ bubblePosition: { x: 'a', y: 2 } }).bubblePosition).toBeNull();
    expect(normalizeLocalSettings({ bubblePosition: { x: 1, y: Number.POSITIVE_INFINITY } }).bubblePosition).toBeNull();
    expect(normalizeLocalSettings({ bubblePosition: 'corner' }).bubblePosition).toBeNull();
  });

  it('narrows overrides and engine preferences', () => {
    expect(isLangOverride('auto')).toBe(true);
    expect(isLangOverride('es')).toBe(true);
    expect(isLangOverride('fr')).toBe(false);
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
    const settings = { ...DEFAULT_SYNC_SETTINGS, voiceByLang: { en: 'max', es: 'bogus' } };
    expect(resolveVoice(settings, 'en')).toBe('max');
    expect(resolveVoice(settings, 'es')).toBe('sofia');
  });
});
