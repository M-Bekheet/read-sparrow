/**
 * Typed settings over `chrome.storage.sync` (small, follows the user) and `chrome.storage.local`
 * (machine-specific: download state, player position and minimized bubble, idle unload).
 *
 * The pure `normalize*` functions are the single place where stored data is validated; a
 * corrupted or outdated value must never crash a context.
 */

import { DEFAULT_HIGHLIGHT_COLOR, normalizeHighlightColor } from './highlight-colors';
import { DEFAULT_MODEL_VARIANT, MODEL_VARIANTS, normalizeModelVariant, type ModelVariant } from '../engine/download';
import { isLang, normalizeVoiceForLang, type Lang } from './languages';

export type LangOverride = 'auto' | Lang;

export const LANG_OVERRIDES: readonly LangOverride[] = ['auto', 'en', 'es'];

export const MIN_SPEED = 0.5;
/**
 * Highest speed the slider offers. Synthesis always runs at 1× and WSOLA compresses the audio, so
 * the compute needed per second played is rtf × speed: a slow machine falls behind at high speeds
 * (see `maxSmoothSpeed` in system-check.ts).
 */
export const MAX_SPEED = 3;
export const SPEED_STEP = 0.1;
export const DEFAULT_SPEED = 1;

export type HighlightStyle = 'word' | 'sentence' | 'off';

export const HIGHLIGHT_STYLES: readonly HighlightStyle[] = ['word', 'sentence', 'off'];

/** Minutes without playback before the model is unloaded (0 = keep it loaded). */
export const IDLE_UNLOAD_CHOICES = [1, 5, 15, 30, 0] as const;
export type IdleUnloadMinutes = (typeof IDLE_UNLOAD_CHOICES)[number];

/** Top-left offset in viewport CSS pixels (the bar's top-edge position or the bubble's corner). */
export interface PlayerPosition {
  x: number;
  y: number;
}

export interface SyncSettings {
  voiceByLang: Record<Lang, string>;
  speed: number;
  langOverride: LangOverride;
  autoScroll: boolean;
  /** Word + sentence (default), sentence only, or no highlight. */
  highlight: HighlightStyle;
  /** Base highlight color, `#rrggbb` (see src/shared/highlight-colors.ts). */
  highlightColor: string;
}

export interface LocalSettings {
  /** The voice model pack is downloaded (a hint for onboarding; the cache is the source of truth). */
  modelDownloaded: boolean;
  /** The voice model reading uses: `nano` (default, small) or `mini` (higher quality, larger). */
  modelVariant: ModelVariant;
  playerPosition: PlayerPosition | null;
  /** The player is shown as the compact floating bubble instead of the top bar. */
  playerMinimized: boolean;
  /** Bubble top-left in viewport pixels; null keeps the default bottom-right corner. */
  bubblePosition: PlayerPosition | null;
  idleUnloadMin: IdleUnloadMinutes;
  /** Listening sessions that finished or lasted a minute (for the one-time rating prompt). */
  successfulSessions: number;
  /** The rating prompt was shown (it never shows again). */
  ratingPromptDone: boolean;
}

export const DEFAULT_SYNC_SETTINGS: SyncSettings = {
  voiceByLang: {
    en: 'eleanor',
    es: 'sofia',
  },
  speed: DEFAULT_SPEED,
  langOverride: 'auto',
  autoScroll: true,
  highlight: 'word',
  highlightColor: DEFAULT_HIGHLIGHT_COLOR,
};

export const DEFAULT_LOCAL_SETTINGS: LocalSettings = {
  modelDownloaded: false,
  modelVariant: DEFAULT_MODEL_VARIANT,
  playerPosition: null,
  playerMinimized: false,
  bubblePosition: null,
  idleUnloadMin: 5,
  successfulSessions: 0,
  ratingPromptDone: false,
};

export function clampSpeed(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_SPEED;
  const clamped = Math.min(MAX_SPEED, Math.max(MIN_SPEED, value));
  return Math.round(clamped * 10) / 10;
}

export function isHighlightStyle(value: unknown): value is HighlightStyle {
  return value === 'word' || value === 'sentence' || value === 'off';
}

function isIdleUnload(value: unknown): value is IdleUnloadMinutes {
  return (IDLE_UNLOAD_CHOICES as readonly unknown[]).includes(value);
}

export function isLangOverride(value: unknown): value is LangOverride {
  return value === 'auto' || isLang(value);
}

function isPlayerPosition(value: unknown): value is PlayerPosition {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as PlayerPosition).x === 'number' &&
    Number.isFinite((value as PlayerPosition).x) &&
    typeof (value as PlayerPosition).y === 'number' &&
    Number.isFinite((value as PlayerPosition).y)
  );
}

function normalizeStoredVoice(id: unknown, lang: Lang): string {
  for (const variant of MODEL_VARIANTS) {
    const voice = normalizeVoiceForLang(id, lang, variant);
    if (voice === id) return voice;
  }
  return normalizeVoiceForLang(id, lang, DEFAULT_MODEL_VARIANT);
}

/** Merges unknown stored data with the defaults and repairs invalid fields. */
export function normalizeSyncSettings(raw: unknown): SyncSettings {
  const source = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const voices = typeof source.voiceByLang === 'object' && source.voiceByLang !== null
    ? (source.voiceByLang as Record<string, unknown>)
    : {};
  return {
    // The stored voice is per language, not per model: keep it when any model offers it (a mini
    // voice such as `lucia` must survive while nano is active); `resolveVoice` maps it per model.
    voiceByLang: {
      en: normalizeStoredVoice(voices.en, 'en'),
      es: normalizeStoredVoice(voices.es, 'es'),
    },
    speed: typeof source.speed === 'number' ? clampSpeed(source.speed) : DEFAULT_SPEED,
    langOverride: isLangOverride(source.langOverride) ? source.langOverride : 'auto',
    autoScroll: typeof source.autoScroll === 'boolean' ? source.autoScroll : true,
    highlight: isHighlightStyle(source.highlight) ? source.highlight : 'word',
    highlightColor: normalizeHighlightColor(source.highlightColor),
  };
}

/** Merges unknown stored data with the defaults and repairs invalid fields. */
export function normalizeLocalSettings(raw: unknown): LocalSettings {
  const source = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  return {
    modelDownloaded:
      typeof source.modelDownloaded === 'boolean'
        ? source.modelDownloaded
        : DEFAULT_LOCAL_SETTINGS.modelDownloaded,
    modelVariant: normalizeModelVariant(source.modelVariant),
    playerPosition: isPlayerPosition(source.playerPosition) ? source.playerPosition : null,
    playerMinimized: source.playerMinimized === true,
    bubblePosition: isPlayerPosition(source.bubblePosition) ? source.bubblePosition : null,
    idleUnloadMin: isIdleUnload(source.idleUnloadMin) ? source.idleUnloadMin : DEFAULT_LOCAL_SETTINGS.idleUnloadMin,
    successfulSessions:
      typeof source.successfulSessions === 'number' && Number.isInteger(source.successfulSessions) && source.successfulSessions >= 0
        ? source.successfulSessions
        : 0,
    ratingPromptDone: source.ratingPromptDone === true,
  };
}

function hasStorage(area: 'sync' | 'local'): boolean {
  return typeof chrome !== 'undefined' && chrome.storage !== undefined && chrome.storage[area] !== undefined;
}

export async function getSyncSettings(): Promise<SyncSettings> {
  if (!hasStorage('sync')) return { ...DEFAULT_SYNC_SETTINGS, voiceByLang: { ...DEFAULT_SYNC_SETTINGS.voiceByLang } };
  const stored = await chrome.storage.sync.get(Object.keys(DEFAULT_SYNC_SETTINGS));
  return normalizeSyncSettings(stored);
}

export async function setSyncSettings(patch: Partial<SyncSettings>): Promise<SyncSettings> {
  const next = normalizeSyncSettings({ ...(await getSyncSettings()), ...patch });
  if (hasStorage('sync')) await chrome.storage.sync.set(next);
  return next;
}

export async function getLocalSettings(): Promise<LocalSettings> {
  if (!hasStorage('local')) return { ...DEFAULT_LOCAL_SETTINGS };
  const stored = await chrome.storage.local.get(Object.keys(DEFAULT_LOCAL_SETTINGS));
  return normalizeLocalSettings(stored);
}

export async function setLocalSettings(patch: Partial<LocalSettings>): Promise<LocalSettings> {
  const next = normalizeLocalSettings({ ...(await getLocalSettings()), ...patch });
  if (hasStorage('local')) await chrome.storage.local.set(next);
  return next;
}

/** Subscribes to settings changes; returns an unsubscribe function. */
export function onSyncSettingsChanged(
  handler: (settings: SyncSettings, changes: Record<string, chrome.storage.StorageChange>) => void,
): () => void {
  if (!hasStorage('sync')) return () => {};
  const listener = (
    changes: Record<string, chrome.storage.StorageChange>,
    areaName: string,
  ): void => {
    if (areaName !== 'sync') return;
    const touched = Object.keys(DEFAULT_SYNC_SETTINGS).some((key) => key in changes);
    if (!touched) return;
    void getSyncSettings().then((settings) => handler(settings, changes));
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}

/** Subscribes to changes of the chosen voice model (`local.modelVariant`); returns an unsubscribe function. */
export function onModelVariantChanged(handler: (variant: ModelVariant) => void): () => void {
  if (!hasStorage('local')) return () => {};
  const listener = (changes: Record<string, chrome.storage.StorageChange>, areaName: string): void => {
    if (areaName !== 'local' || !('modelVariant' in changes)) return;
    handler(normalizeModelVariant(changes['modelVariant']?.newValue));
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}

/** Resolves the language to synthesize with, honouring the manual override. */
export function resolveLang(override: LangOverride, detected: Lang): Lang {
  return override === 'auto' ? detected : override;
}

/** Resolves the voice for a language from the settings, falling back to the default voice. */
export function resolveVoice(settings: SyncSettings, lang: Lang, variant: ModelVariant = DEFAULT_MODEL_VARIANT): string {
  return normalizeVoiceForLang(settings.voiceByLang[lang], lang, variant);
}
