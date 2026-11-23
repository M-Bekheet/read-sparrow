/**
 * Typed settings over `chrome.storage.sync` (small, follows the user) and `chrome.storage.local`
 * (machine-specific: selected engine, download state, player position).
 *
 * The pure `normalize*` functions are the single place where stored data is validated; a
 * corrupted or outdated value must never crash a context.
 */

import { isLang, normalizeVoiceForLang, type Lang } from './languages';
import {
  isBackendPreference,
  isVariantPreference,
  type BackendPreference,
  type VariantPreference,
} from './model-plan';

export type LangOverride = 'auto' | Lang;

export const LANG_OVERRIDES: readonly LangOverride[] = ['auto', 'en', 'es'];

/** A device the engine actually ran on. */
export type EngineDevice = 'webgpu' | 'wasm';

export const MIN_SPEED = 0.5;
export const MAX_SPEED = 2;
export const SPEED_STEP = 0.1;
export const DEFAULT_SPEED = 1;

export interface PlayerPosition {
  x: number;
  y: number;
}

export interface SyncSettings {
  voiceByLang: Record<Lang, string>;
  speed: number;
  langOverride: LangOverride;
  autoScroll: boolean;
}

export interface LocalSettings {
  /** Forced backend (troubleshooting); `auto` prefers WebGPU. */
  backend: BackendPreference;
  /** "Smaller / faster" (q8) vs "Best quality" (fp32); `auto` follows the backend. */
  modelVariant: VariantPreference;
  /** WebGPU failed at runtime (ER-5); `auto` uses WASM until the user retries WebGPU. */
  gpuFailed: boolean;
  /** Device the engine last loaded on (diagnostics). */
  lastDevice: EngineDevice | null;
  modelDownloaded: boolean;
  playerPosition: PlayerPosition | null;
}

export const DEFAULT_SYNC_SETTINGS: SyncSettings = {
  voiceByLang: {
    en: 'af_heart',
    es: 'ef_dora',
  },
  speed: DEFAULT_SPEED,
  langOverride: 'auto',
  autoScroll: true,
};

export const DEFAULT_LOCAL_SETTINGS: LocalSettings = {
  backend: 'auto',
  modelVariant: 'auto',
  gpuFailed: false,
  lastDevice: null,
  modelDownloaded: false,
  playerPosition: null,
};

export function clampSpeed(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_SPEED;
  const clamped = Math.min(MAX_SPEED, Math.max(MIN_SPEED, value));
  return Math.round(clamped * 10) / 10;
}

export function isLangOverride(value: unknown): value is LangOverride {
  return value === 'auto' || isLang(value);
}

export function isEngineDevice(value: unknown): value is EngineDevice {
  return value === 'webgpu' || value === 'wasm';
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

/** Merges unknown stored data with the defaults and repairs invalid fields. */
export function normalizeSyncSettings(raw: unknown): SyncSettings {
  const source = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const voices = typeof source.voiceByLang === 'object' && source.voiceByLang !== null
    ? (source.voiceByLang as Record<string, unknown>)
    : {};
  return {
    voiceByLang: {
      en: normalizeVoiceForLang(voices.en, 'en'),
      es: normalizeVoiceForLang(voices.es, 'es'),
    },
    speed: typeof source.speed === 'number' ? clampSpeed(source.speed) : DEFAULT_SPEED,
    langOverride: isLangOverride(source.langOverride) ? source.langOverride : 'auto',
    autoScroll: typeof source.autoScroll === 'boolean' ? source.autoScroll : true,
  };
}

/** Merges unknown stored data with the defaults and repairs invalid fields. */
export function normalizeLocalSettings(raw: unknown): LocalSettings {
  const source = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  return {
    backend: isBackendPreference(source.backend) ? source.backend : DEFAULT_LOCAL_SETTINGS.backend,
    modelVariant: isVariantPreference(source.modelVariant)
      ? source.modelVariant
      : DEFAULT_LOCAL_SETTINGS.modelVariant,
    gpuFailed: typeof source.gpuFailed === 'boolean' ? source.gpuFailed : false,
    lastDevice: isEngineDevice(source.lastDevice) ? source.lastDevice : null,
    modelDownloaded:
      typeof source.modelDownloaded === 'boolean'
        ? source.modelDownloaded
        : DEFAULT_LOCAL_SETTINGS.modelDownloaded,
    playerPosition: isPlayerPosition(source.playerPosition) ? source.playerPosition : null,
  };
}

function hasStorage(area: 'sync' | 'local'): boolean {
  return typeof chrome !== 'undefined' && chrome.storage !== undefined && chrome.storage[area] !== undefined;
}

export async function getSyncSettings(): Promise<SyncSettings> {
  if (!hasStorage('sync')) return { ...DEFAULT_SYNC_SETTINGS, voiceByLang: { ...DEFAULT_SYNC_SETTINGS.voiceByLang } };
  const stored = await chrome.storage.sync.get([
    'voiceByLang',
    'speed',
    'langOverride',
    'autoScroll',
  ]);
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

/** Resolves the language to synthesize with, honouring the manual override. */
export function resolveLang(override: LangOverride, detected: Lang): Lang {
  return override === 'auto' ? detected : override;
}

/** Resolves the voice for a language from the settings, falling back to the default voice. */
export function resolveVoice(settings: SyncSettings, lang: Lang): string {
  return normalizeVoiceForLang(settings.voiceByLang[lang], lang);
}
