/**
 * Pure presentation helpers and the player view model.
 *
 * The player renders exactly what this function returns; the session owns playback truth and
 * never lets the view hold any. Keeping the derivation pure makes the labels and the
 * "what is visible right now" rules testable without a DOM.
 */

import { getVoice, type Lang } from '../../shared/languages';
import type { PlaybackError, PlaybackState } from '../../shared/messages';
import { clampSpeed, type LangOverride } from '../../shared/settings';
import { secondsRemaining } from '../../shared/rate';

export type PlayerTheme = 'light' | 'dark';

export interface PlayerViewInput {
  state: PlaybackState;
  /** First-run consent is visible (cleared optimistically when the user answers). */
  showConsent: boolean;
  downloadSizeBytes?: number | undefined;
  /** Size of the smaller model the prompt can offer instead, when there is one. */
  downloadAlternativeBytes?: number | undefined;
  download: { loaded: number; total: number; bytesPerSecond?: number } | null;
  notice: string | null;
  error: PlaybackError | null;
  finished: boolean;
  stopped: boolean;
  noContent: boolean;
  lang: Lang;
  langOverride: LangOverride;
  voiceByLang: Record<Lang, string>;
  speed: number;
  autoScrollPaused: boolean;
  theme: PlayerTheme;
  /** One-time "rate it" line (after the third successful session). */
  ratingPrompt?: boolean;
}

export interface PlayerView {
  state: PlaybackState;
  /** Primary button shows the Pause icon (playing, or working with a pause intent available). */
  playing: boolean;
  /** Spinner on the primary button (loadingModel / buffering). */
  busy: boolean;
  primaryLabel: string;
  showConsent: boolean;
  consentText: string;
  /** Label of the "smaller model" button, or null when there is no alternative. */
  consentAlternativeLabel: string | null;
  downloadText: string | null;
  downloadFraction: number | null;
  notice: string | null;
  errorMessage: string | null;
  finished: boolean;
  stopped: boolean;
  noContent: boolean;
  backToReading: boolean;
  voiceLabel: string;
  voiceAriaLabel: string;
  speed: number;
  speedLabel: string;
  lang: Lang;
  langOverride: LangOverride;
  voiceByLang: Record<Lang, string>;
  theme: PlayerTheme;
  ratingPrompt: boolean;
}

export function formatSpeed(speed: number): string {
  return `${clampSpeed(speed).toFixed(1)}x`;
}

export function formatMegabytes(bytes: number): string {
  const megabytes = Math.max(0, bytes) / 1_000_000;
  const rounded = megabytes >= 99.5 ? Math.round(megabytes) : Math.round(megabytes * 10) / 10;
  return `${rounded} MB`;
}

export function consentPrompt(sizeBytes?: number): string {
  if (sizeBytes === undefined || !Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    return 'Download voice model (one time)?';
  }
  return `Download voice model (${formatMegabytes(sizeBytes)}, one time)?`;
}

/** "4.1 MB/s · 0:12 left", padded with FIGURE SPACEs so its width only changes when it appears. */
export function downloadRateText(loaded: number, total: number, bytesPerSecond?: number): string {
  if (bytesPerSecond === undefined || !Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return '';
  const mbps = Math.min(999.9, bytesPerSecond / 1_000_000);
  const rate = mbps.toFixed(1).padStart(5, '\u2007');
  const left = secondsRemaining(loaded, total, bytesPerSecond);
  if (left === undefined) return `${rate} MB/s`;
  const capped = Math.min(left, 99 * 60 + 59);
  const clock = `${Math.floor(capped / 60)}:${String(capped % 60).padStart(2, '0')}`.padStart(5, '\u2007');
  return `${rate} MB/s · ${clock} left`;
}

export function downloadProgressText(loaded: number, total: number, bytesPerSecond?: number): string {
  if (!Number.isFinite(total) || total <= 0) return 'Downloading voice model…';
  // Whole megabytes, with the loaded count padded to the total's digit count using FIGURE SPACE
  // (U+2007, same advance as a digit under tabular-nums), so the text width never changes while the
  // download runs. A width change would re-center the whole player and make it flicker.
  const toMb = (bytes: number): number => Math.round(Math.max(0, bytes) / 1_000_000);
  const totalMb = String(toMb(total));
  const loadedMb = String(Math.min(toMb(loaded), Number(totalMb))).padStart(totalMb.length, '\u2007');
  const rate = downloadRateText(loaded, total, bytesPerSecond);
  return `Downloading voice model, ${loadedMb} of ${totalMb} MB${rate === '' ? '' : ` · ${rate}`}`;
}

export function voiceLabelOf(lang: Lang, voiceId: string): string {
  const voice = getVoice(voiceId);
  return `${lang.toUpperCase()} · ${voice?.label ?? voiceId}`;
}

export function voiceAriaLabelOf(lang: Lang, voiceId: string): string {
  const voice = getVoice(voiceId);
  const language = lang === 'es' ? 'Spanish' : 'English';
  return `Voice and language: ${language}, ${voice?.label ?? voiceId}`;
}

/** Keeps the dragged player on screen at any zoom level (UI-3). */
export function clampPlayerLeft(
  left: number,
  playerWidth: number,
  viewportWidth: number,
  margin = 8,
): number {
  const max = Math.max(margin, viewportWidth - Math.max(0, playerWidth) - margin);
  if (!Number.isFinite(left)) return margin;
  return Math.min(Math.max(margin, left), max);
}

export function buildPlayerView(input: PlayerViewInput): PlayerView {
  const speed = clampSpeed(input.speed);
  const voice = input.voiceByLang[input.lang];
  const busy = input.state === 'loadingModel' || input.state === 'buffering';
  const playing =
    input.state === 'playing' ||
    input.state === 'buffering' ||
    input.state === 'loadingModel';

  let downloadText: string | null = null;
  let downloadFraction: number | null = null;
  if (input.download !== null) {
    downloadText = downloadProgressText(
      input.download.loaded,
      input.download.total,
      input.download.bytesPerSecond,
    );
    downloadFraction =
      input.download.total > 0
        ? Math.min(1, Math.max(0, input.download.loaded / input.download.total))
        : null;
  }

  return {
    state: input.state,
    playing,
    busy,
    primaryLabel: playing ? 'Pause' : 'Play',
    showConsent: input.showConsent,
    consentText: consentPrompt(input.downloadSizeBytes),
    consentAlternativeLabel:
      input.downloadAlternativeBytes !== undefined && input.downloadAlternativeBytes > 0
        ? `Smaller (${formatMegabytes(input.downloadAlternativeBytes)})`
        : null,
    downloadText,
    downloadFraction,
    notice: input.notice,
    errorMessage: input.error?.message ?? null,
    finished: input.finished,
    stopped: input.stopped,
    noContent: input.noContent,
    backToReading: input.autoScrollPaused,
    voiceLabel: voiceLabelOf(input.lang, voice),
    voiceAriaLabel: voiceAriaLabelOf(input.lang, voice),
    speed,
    speedLabel: formatSpeed(speed),
    lang: input.lang,
    langOverride: input.langOverride,
    voiceByLang: input.voiceByLang,
    theme: input.theme,
    ratingPrompt: input.ratingPrompt === true,
  };
}

/** Screen-reader announcement for a playback state change (aria-live polite). */
export function stateAnnouncement(
  state: PlaybackState,
  options: { stopped: boolean; errorMessage: string | null },
): string | null {
  switch (state) {
    case 'loadingModel':
      return 'Loading voice model';
    case 'downloadConsent':
      return 'Voice model download needed';
    case 'buffering':
      return null;
    case 'playing':
      return 'Playing';
    case 'paused':
      return 'Paused';
    case 'finished':
      return 'Finished';
    case 'error':
      return options.errorMessage === null ? 'Error' : `Error: ${options.errorMessage}`;
    case 'idle':
      return options.stopped ? 'Stopped' : null;
    default:
      return null;
  }
}
