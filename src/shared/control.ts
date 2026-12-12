/**
 * Control-channel messages that are not playback commands: the toolbar "toggle" the service
 * worker sends to an existing content script, the settings bridge the offscreen document needs
 * (offscreen documents only get `chrome.runtime`, never `chrome.storage`), and the options-page
 * model status / clear-model requests relayed through the service worker.
 *
 * Playback traffic lives in `messages.ts`; this module is deliberately separate so the router's
 * small request/response surface cannot accidentally accept a playback message.
 */

import type { ModelVariant } from '../engine/download';
import type { Lang } from './languages';
import type { LocalSettings } from './settings';

/** Content script → service worker: open the options page (the player's settings button). */
export const OPEN_OPTIONS_CHANNEL = 'read-aloud:open-options';

/** Service worker → content script: the toolbar icon / shortcut was pressed, or "Read from here". */
export const ACTION_CHANNEL = 'read-aloud:action';

/** What the service worker knows about a "Read from here" menu click (contextMenus onClicked). */
export interface ReadFromHereRequest {
  /** The menu was opened on selected text. */
  selection: boolean;
  /** The frame the menu was opened in (0 = the top document). */
  frameId: number;
  /** Firefox only: the right-clicked element, for `menus.getTargetElement`. */
  targetElementId?: number;
}

export type TabAction = { action: 'toggle' } | { action: 'readFromHere'; request: ReadFromHereRequest };

export type ActionEnvelope = { channel: typeof ACTION_CHANNEL } & TabAction;

export interface ActionResponse {
  channel: typeof ACTION_CHANNEL;
  handled: boolean;
}

/**
 * Options page (or offscreen) → service worker, and service worker → offscreen (relayed).
 * `relayed` marks the copy the service worker re-sends so the two listeners never both answer.
 */
export const CONTROL_CHANNEL = 'read-aloud:control';

export const CONTROL_ACTIONS = [
  'modelStatus',
  'clearModel',
  'closeOffscreen',
  'modelInventory',
  'downloadModel',
  'cancelDownload',
  'deleteVariant',
  'systemInfo',
  'benchmark',
  'previewVoice',
  'stopPreview',
] as const;

export type ControlAction = (typeof CONTROL_ACTIONS)[number];

export interface ControlRequest {
  channel: typeof CONTROL_CHANNEL;
  action: ControlAction;
  /** Set by the service worker when it forwards an options-page request to the offscreen doc. */
  relayed?: boolean;
  /** For `downloadModel` / `deleteVariant`. */
  variant?: ModelVariant;
  /** For `previewVoice`. */
  lang?: Lang;
  voice?: string;
}

/** The model pack as the options page shows it. */
export interface VariantInventory {
  variant: ModelVariant;
  /** The pack's pinned revision (full hash). */
  revision: string;
  /** Download size from the pinned revision. */
  bytes: number;
  cached: boolean;
  /** Bytes actually stored in the Cache API for the pack's files (0 when absent). */
  onDisk: number;
}

export interface ModelInventory {
  variants: VariantInventory[];
  /** The nano pack's pinned revision (kept for older callers; each variant carries its own). */
  revision: string;
  /** An options/onboarding download in progress, so a reopened page can show it. */
  activeDownload: { variant: ModelVariant; loaded: number; total: number } | null;
}

export interface ModelInventoryResult {
  ok: true;
  inventory: ModelInventory;
}

/**
 * Offscreen → every extension page: progress of a download started from the options page or
 * onboarding (`downloadModel`). Broadcast because the page that started it may have been closed and
 * reopened; whoever is listening renders it.
 */
export const MODEL_DOWNLOAD_CHANNEL = 'read-aloud:model-download';

export type ModelDownloadPhase = 'downloading' | 'done' | 'cancelled' | 'error';

export interface ModelDownloadEvent {
  channel: typeof MODEL_DOWNLOAD_CHANNEL;
  variant: ModelVariant;
  phase: ModelDownloadPhase;
  loaded: number;
  total: number;
  bytesPerSecond?: number;
  /** True once the files come from the backup source. */
  backup?: boolean;
  error?: { code: string; message: string; neededBytes?: number };
}

export function isModelDownloadEvent(value: unknown): value is ModelDownloadEvent {
  return (
    isRecord(value) &&
    value.channel === MODEL_DOWNLOAD_CHANNEL &&
    isVariant(value.variant) &&
    (value.phase === 'downloading' || value.phase === 'done' || value.phase === 'cancelled' || value.phase === 'error') &&
    typeof value.loaded === 'number' &&
    typeof value.total === 'number'
  );
}

function isVariant(value: unknown): value is ModelVariant {
  return value === 'nano' || value === 'mini';
}

export interface ModelStatusResult {
  ok: true;
  variant: ModelVariant;
  cached: boolean;
  /** Bytes the pack needs when it is not cached. */
  bytes: number;
}

export interface ControlFailure {
  ok: false;
  error: string;
}

export interface ControlSuccess {
  ok: true;
}

export interface SystemInfo {
  /** Cross-origin isolated playback document (SharedArrayBuffer → ORT threads). */
  isolated: boolean;
  cores: number;
  /** ORT WASM threads the engine uses. */
  threads: number;
  /** `navigator.deviceMemory` in GB (a coarse, capped value), or null where the browser hides it. */
  memoryGb: number | null;
}

export interface SystemInfoResult {
  ok: true;
  system: SystemInfo;
}

export interface BenchmarkResult {
  ok: true;
  benchmark: {
    /** The model the benchmark ran against. */
    variant: ModelVariant;
    device: 'wasm' | 'none';
    loadMs: number;
    firstMs: number;
    audioSeconds: number;
    wallSeconds: number;
    rtf: number;
  };
}

export type ControlResponse =
  | ModelStatusResult
  | ModelInventoryResult
  | SystemInfoResult
  | BenchmarkResult
  | ControlSuccess
  | ControlFailure;

export function isSystemInfoResult(value: unknown): value is SystemInfoResult {
  return (
    isRecord(value) &&
    value.ok === true &&
    isRecord(value.system) &&
    typeof value.system.isolated === 'boolean' &&
    typeof value.system.threads === 'number'
  );
}

export function isBenchmarkResult(value: unknown): value is BenchmarkResult {
  return isRecord(value) && value.ok === true && isRecord(value.benchmark) && typeof value.benchmark.rtf === 'number';
}

/** Offscreen → service worker: settings live behind this channel (offscreen has no chrome.storage). */
export const SETTINGS_CHANNEL = 'read-aloud:settings';

export type SettingsRequest =
  | { channel: typeof SETTINGS_CHANNEL; op: 'get' }
  | {
      channel: typeof SETTINGS_CHANNEL;
      op: 'save';
      /** Merged into `chrome.storage.local` and normalized by the service worker. */
      local: Partial<LocalSettings>;
    };

export interface SettingsSnapshot {
  channel: typeof SETTINGS_CHANNEL;
  ok: true;
  sync: unknown;
  local: unknown;
}

export interface SettingsFailure {
  channel: typeof SETTINGS_CHANNEL;
  ok: false;
  error: string;
}

export type SettingsResponse = SettingsSnapshot | SettingsFailure;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function isReadFromHereRequest(value: unknown): value is ReadFromHereRequest {
  if (!isRecord(value) || typeof value.selection !== 'boolean') return false;
  if (typeof value.frameId !== 'number' || !Number.isInteger(value.frameId) || value.frameId < 0) return false;
  return value.targetElementId === undefined || (typeof value.targetElementId === 'number' && Number.isInteger(value.targetElementId));
}

export function isTabAction(value: unknown): value is TabAction {
  if (!isRecord(value)) return false;
  if (value.action === 'toggle') return true;
  return value.action === 'readFromHere' && isReadFromHereRequest(value.request);
}

export function isActionEnvelope(value: unknown): value is ActionEnvelope {
  return isRecord(value) && value.channel === ACTION_CHANNEL && isTabAction(value);
}

export function isActionResponse(value: unknown): value is ActionResponse {
  return isRecord(value) && value.channel === ACTION_CHANNEL && value.handled === true;
}

export function isControlRequest(value: unknown): value is ControlRequest {
  if (!isRecord(value) || value.channel !== CONTROL_CHANNEL) return false;
  if (!(CONTROL_ACTIONS as readonly unknown[]).includes(value.action)) return false;
  if (value.variant !== undefined && !isVariant(value.variant)) return false;
  if (value.lang !== undefined && value.lang !== 'en' && value.lang !== 'es') return false;
  if (value.voice !== undefined && typeof value.voice !== 'string') return false;
  return value.relayed === undefined || typeof value.relayed === 'boolean';
}

export function isModelStatusResult(value: unknown): value is ModelStatusResult {
  return (
    isRecord(value) &&
    value.ok === true &&
    isVariant(value.variant) &&
    typeof value.cached === 'boolean' &&
    typeof value.bytes === 'number'
  );
}

export function isModelInventoryResult(value: unknown): value is ModelInventoryResult {
  return (
    isRecord(value) &&
    value.ok === true &&
    isRecord(value.inventory) &&
    Array.isArray(value.inventory.variants)
  );
}

export function isControlFailure(value: unknown): value is ControlFailure {
  return isRecord(value) && value.ok === false && typeof value.error === 'string';
}

/** True for any well-formed control answer (model status or a clear-model success/failure). */
export function isControlResponse(value: unknown): value is ControlResponse {
  if (!isRecord(value) || typeof value.ok !== 'boolean') return false;
  if (value.ok === false) return typeof value.error === 'string';
  return true;
}

export function isSettingsRequest(value: unknown): value is SettingsRequest {
  if (!isRecord(value) || value.channel !== SETTINGS_CHANNEL) return false;
  if (value.op === 'get') return true;
  return value.op === 'save' && isRecord(value.local);
}
