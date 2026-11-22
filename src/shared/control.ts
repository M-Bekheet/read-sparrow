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
import type { EnginePreference } from './settings';

/** Service worker → content script: the toolbar icon / shortcut was pressed. */
export const ACTION_CHANNEL = 'read-aloud:action';

export interface ActionEnvelope {
  channel: typeof ACTION_CHANNEL;
  action: 'toggle';
}

export interface ActionResponse {
  channel: typeof ACTION_CHANNEL;
  handled: boolean;
}

/**
 * Options page (or offscreen) → service worker, and service worker → offscreen (relayed).
 * `relayed` marks the copy the service worker re-sends so the two listeners never both answer.
 */
export const CONTROL_CHANNEL = 'read-aloud:control';

export type ControlAction = 'modelStatus' | 'clearModel' | 'closeOffscreen';

export interface ControlRequest {
  channel: typeof CONTROL_CHANNEL;
  action: ControlAction;
  /** Set by the service worker when it forwards an options-page request to the offscreen doc. */
  relayed?: boolean;
  /** For `modelStatus`: the device preference stored in `chrome.storage.local`. */
  device?: EnginePreference;
}

export interface ModelStatusResult {
  ok: true;
  /** Device the answer refers to (`auto` resolved to the actual device). */
  device: 'webgpu' | 'wasm';
  variant: ModelVariant;
  cached: boolean;
  /** Bytes the variant needs when it is not cached. */
  bytes: number;
}

export interface ControlFailure {
  ok: false;
  error: string;
}

export interface ControlSuccess {
  ok: true;
}

export type ControlResponse = ModelStatusResult | ControlSuccess | ControlFailure;

/** Offscreen → service worker: settings live behind this channel (offscreen has no chrome.storage). */
export const SETTINGS_CHANNEL = 'read-aloud:settings';

export type SettingsRequest =
  | { channel: typeof SETTINGS_CHANNEL; op: 'get' }
  | {
      channel: typeof SETTINGS_CHANNEL;
      op: 'save';
      engine?: EnginePreference;
      modelDownloaded?: boolean;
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

export function isActionEnvelope(value: unknown): value is ActionEnvelope {
  return isRecord(value) && value.channel === ACTION_CHANNEL && value.action === 'toggle';
}

export function isActionResponse(value: unknown): value is ActionResponse {
  return isRecord(value) && value.channel === ACTION_CHANNEL && value.handled === true;
}

export function isControlRequest(value: unknown): value is ControlRequest {
  if (!isRecord(value) || value.channel !== CONTROL_CHANNEL) return false;
  if (value.action !== 'modelStatus' && value.action !== 'clearModel' && value.action !== 'closeOffscreen') {
    return false;
  }
  if (value.device !== undefined && value.device !== 'webgpu' && value.device !== 'wasm') return false;
  return value.relayed === undefined || typeof value.relayed === 'boolean';
}

export function isModelStatusResult(value: unknown): value is ModelStatusResult {
  return (
    isRecord(value) &&
    value.ok === true &&
    (value.device === 'webgpu' || value.device === 'wasm') &&
    (value.variant === 'fp32' || value.variant === 'q8' || value.variant === 'q4') &&
    typeof value.cached === 'boolean' &&
    typeof value.bytes === 'number'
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
  if (value.op !== 'save') return false;
  const engineOk = value.engine === undefined || value.engine === 'webgpu' || value.engine === 'wasm';
  const downloadedOk = value.modelDownloaded === undefined || typeof value.modelDownloaded === 'boolean';
  return engineOk && downloadedOk;
}
