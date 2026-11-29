/**
 * The model download as the options page and onboarding show it: a pure reducer plus the copy for
 * each state, so every transition (and every message the user can see) is unit-tested.
 *
 *   absent ──download──▶ checking ──space ok──▶ downloading ──done──▶ installed
 *                           │                      │  ▲
 *                      space low                cancel│ retry/resume
 *                           ▼                      ▼  │
 *                       lowSpace ──proceed──▶   cancelled / error
 *
 * The worker does the real work (resumable, verified); this module only decides what to render.
 */

import type { ModelVariant } from '../engine/download';
import { downloadRateText } from './rate';

export type DownloadErrorReason = 'offline' | 'quota' | 'network' | 'integrity' | 'unknown';

export type DownloadState =
  | { kind: 'absent' }
  | { kind: 'installed' }
  | { kind: 'checking'; variant: ModelVariant }
  | { kind: 'lowSpace'; variant: ModelVariant; neededBytes: number; availableBytes: number }
  | { kind: 'downloading'; variant: ModelVariant; loaded: number; total: number; bytesPerSecond?: number; backup?: boolean }
  | { kind: 'cancelled'; variant: ModelVariant; loaded: number; total: number }
  | { kind: 'error'; variant: ModelVariant; reason: DownloadErrorReason; message: string };

export type DownloadEvent =
  | { type: 'inventory'; installed: boolean; active?: { variant: ModelVariant; loaded: number; total: number } | null }
  | { type: 'start'; variant: ModelVariant }
  | { type: 'space'; neededBytes: number; availableBytes: number | null }
  | { type: 'proceed' }
  | { type: 'progress'; variant: ModelVariant; loaded: number; total: number; bytesPerSecond?: number; backup?: boolean }
  | { type: 'done' }
  | { type: 'cancelled' }
  | { type: 'failed'; code: string; message: string };

/** Warn when free space is under twice the download (staging + the cached copy, plus headroom). */
export const LOW_SPACE_FACTOR = 2;

export const INITIAL_DOWNLOAD_STATE: DownloadState = { kind: 'absent' };

function variantOf(state: DownloadState): ModelVariant | null {
  return 'variant' in state ? state.variant : null;
}

export function errorReason(code: string): DownloadErrorReason {
  switch (code) {
    case 'offline':
      return 'offline';
    case 'storage-quota':
    case 'quota':
      return 'quota';
    case 'download-failed':
    case 'unavailable':
    case 'network':
    case 'http':
    case 'timeout':
      return 'network';
    case 'integrity':
    case 'size':
      return 'integrity';
    default:
      return 'unknown';
  }
}

export function reduceDownload(state: DownloadState, event: DownloadEvent): DownloadState {
  switch (event.type) {
    case 'inventory':
      if (event.active) {
        return { kind: 'downloading', variant: event.active.variant, loaded: event.active.loaded, total: event.active.total };
      }
      // A finished inventory never interrupts a download, cancel or error the user is looking at.
      if (state.kind === 'downloading' || state.kind === 'checking' || state.kind === 'lowSpace') return state;
      if (event.installed) return { kind: 'installed' };
      return state.kind === 'cancelled' || state.kind === 'error' ? state : { kind: 'absent' };
    case 'start':
      if (state.kind === 'downloading' || state.kind === 'checking') return state;
      return { kind: 'checking', variant: event.variant };
    case 'space': {
      if (state.kind !== 'checking') return state;
      if (event.availableBytes !== null && event.availableBytes < event.neededBytes * LOW_SPACE_FACTOR) {
        return { kind: 'lowSpace', variant: state.variant, neededBytes: event.neededBytes, availableBytes: event.availableBytes };
      }
      return { kind: 'downloading', variant: state.variant, loaded: 0, total: event.neededBytes };
    }
    case 'proceed':
      if (state.kind !== 'lowSpace') return state;
      return { kind: 'downloading', variant: state.variant, loaded: 0, total: state.neededBytes };
    case 'progress':
      return {
        kind: 'downloading',
        variant: event.variant,
        loaded: event.loaded,
        total: event.total,
        ...(event.bytesPerSecond === undefined ? {} : { bytesPerSecond: event.bytesPerSecond }),
        ...(event.backup === true ? { backup: true } : {}),
      };
    case 'done':
      return { kind: 'installed' };
    case 'cancelled': {
      const variant = variantOf(state);
      if (variant === null) return state;
      const loaded = state.kind === 'downloading' ? state.loaded : 0;
      const total = state.kind === 'downloading' ? state.total : 0;
      return { kind: 'cancelled', variant, loaded, total };
    }
    case 'failed': {
      const variant = variantOf(state);
      if (variant === null) return state;
      return { kind: 'error', variant, reason: errorReason(event.code), message: event.message };
    }
    default:
      return state;
  }
}

export type DownloadAction = 'download' | 'proceed' | 'cancel' | 'resume' | 'retry' | null;

export interface DownloadView {
  /** One-line status. */
  text: string;
  /** 0–1 while downloading, null otherwise. */
  fraction: number | null;
  primary: DownloadAction;
  /** Shown as a secondary button (cancel while downloading or in the low-space warning). */
  secondary: DownloadAction;
  tone: 'neutral' | 'warning' | 'error' | 'success';
  /** A failed download offers "Report a problem" (not for a full disk). */
  report: boolean;
}

function megabytes(bytes: number): string {
  const value = Math.max(0, bytes) / 1_000_000;
  return `${value >= 99.5 ? Math.round(value) : Math.round(value * 10) / 10} MB`;
}

export function describeDownload(state: DownloadState): DownloadView {
  switch (state.kind) {
    case 'absent':
      return { text: 'Not downloaded', fraction: null, primary: 'download', secondary: null, tone: 'neutral', report: false };
    case 'installed':
      return { text: 'Installed on this device', fraction: null, primary: null, secondary: null, tone: 'success', report: false };
    case 'checking':
      return { text: 'Checking free space…', fraction: null, primary: null, secondary: null, tone: 'neutral', report: false };
    case 'lowSpace':
      return {
        text: `Low disk space: ${megabytes(state.availableBytes)} free for a ${megabytes(state.neededBytes)} download. It may fail; free some space first if you can.`,
        fraction: null,
        primary: 'proceed',
        secondary: 'cancel',
        tone: 'warning',
        report: false,
      };
    case 'downloading': {
      const fraction = state.total > 0 ? Math.min(1, Math.max(0, state.loaded / state.total)) : null;
      return {
        text: downloadingText(state.loaded, state.total, state.bytesPerSecond, state.backup === true),
        fraction,
        primary: null,
        secondary: 'cancel',
        tone: 'neutral',
        report: false,
      };
    }
    case 'cancelled':
      return {
        text: state.loaded > 0 ? `Paused at ${megabytes(state.loaded)}. Resume continues where it stopped.` : 'Download cancelled.',
        fraction: null,
        primary: state.loaded > 0 ? 'resume' : 'download',
        secondary: null,
        tone: 'neutral',
        report: false,
      };
    case 'error':
      return {
        text: errorText(state.reason, state.message),
        fraction: null,
        primary: 'retry',
        secondary: null,
        tone: 'error',
        report: state.reason !== 'quota' && state.reason !== 'offline',
      };
    default:
      return { text: '', fraction: null, primary: null, secondary: null, tone: 'neutral', report: false };
  }
}

const FIGURE_SPACE = '\u2007';

/**
 * "Downloading… 45% · 19 of 42 MB · 3.2 MB/s · 0:07 left". Whole megabytes and percent, padded with
 * FIGURE SPACE (a digit's width under tabular-nums) so the line keeps its width for the whole
 * download; only the rate's first appearance lengthens it.
 */
export function downloadingText(loaded: number, total: number, bytesPerSecond?: number, backup = false): string {
  const lead = backup ? 'Still downloading from a backup source…' : 'Downloading…';
  if (!(total > 0)) return `${lead} ${megabytes(loaded)}`;
  const fraction = Math.min(1, Math.max(0, loaded / total));
  const percent = String(Math.floor(fraction * 100)).padStart(3, FIGURE_SPACE);
  const totalMb = String(Math.round(total / 1_000_000));
  const loadedMb = String(Math.min(Math.round(Math.max(0, loaded) / 1_000_000), Number(totalMb))).padStart(totalMb.length, FIGURE_SPACE);
  if (backup) return `${lead} ${percent}% · ${loadedMb} of ${totalMb} MB`;
  const rate = downloadRateText(loaded, total, bytesPerSecond);
  return `${lead} ${percent}% · ${loadedMb} of ${totalMb} MB${rate === '' ? '' : ` · ${rate}`}`;
}

function errorText(reason: DownloadErrorReason, message: string): string {
  switch (reason) {
    case 'offline':
      return "You're offline. Connect to the internet, then try again. What was downloaded is kept.";
    case 'quota':
      return 'Not enough disk space for the voice. Free up some space, then try again.';
    case 'network':
      return "Couldn't download the voice. Check your internet connection, then try again. What was downloaded is kept.";
    case 'integrity':
      return "A downloaded file didn't match the expected one and was deleted. Try again to download it.";
    default:
      return `The download failed: ${message}`;
  }
}

export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} s`;
  const minutes = Math.floor(s / 60);
  const rest = s % 60;
  return rest === 0 ? `${minutes} min` : `${minutes} min ${rest} s`;
}
