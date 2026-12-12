/**
 * Pure presentation helpers and the player view model.
 *
 * The player renders exactly what this function returns; the session owns playback truth and
 * never lets the view hold any. Keeping the derivation pure makes the labels and the
 * "what is visible right now" rules testable without a DOM.
 */

import type { ModelVariant } from '../../engine/download';
import { getVoice, normalizeVoiceForLang, type Lang } from '../../shared/languages';
import type { PlaybackError, PlaybackState } from '../../shared/messages';
import { clampSpeed, type LangOverride, type PlayerPosition } from '../../shared/settings';
import type { ModelRecommendation } from '../../shared/system-check';
import { downloadRateText } from '../../shared/rate';

export { downloadRateText };

export type PlayerTheme = 'light' | 'dark';

/** Diameter of the minimized bubble (a comfortable touch target). */
export const BUBBLE_SIZE = 48;
/** Distance of the default bubble position from the viewport edges. */
export const BUBBLE_INSET = 16;
/** Distance the bubble keeps from the viewport edges while dragged. */
export const BUBBLE_MARGIN = 8;

export interface SafeAreaInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export const NO_SAFE_AREA: SafeAreaInsets = { top: 0, right: 0, bottom: 0, left: 0 };

export interface PlayerViewInput {
  state: PlaybackState;
  /** First-run consent is visible (cleared optimistically when the user answers). */
  showConsent: boolean;
  downloadSizeBytes?: number | undefined;
  download: { loaded: number; total: number; bytesPerSecond?: number; backup?: boolean } | null;
  notice: string | null;
  error: PlaybackError | null;
  finished: boolean;
  stopped: boolean;
  noContent: boolean;
  lang: Lang;
  langOverride: LangOverride;
  voiceByLang: Record<Lang, string>;
  /** The active model, whose voices the picker lists (default nano). */
  modelVariant?: ModelVariant;
  /** Spec-based suggestion shown in the first-run prompt; null/omitted shows none. */
  recommendedModel?: ModelRecommendation | null;
  speed: number;
  autoScrollPaused: boolean;
  theme: PlayerTheme;
  /** The player is the compact floating bubble rather than the top bar. */
  minimized: boolean;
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
  downloadText: string | null;
  downloadFraction: number | null;
  notice: string | null;
  errorMessage: string | null;
  /** The error offers "Report a problem" (download and engine failures, not page limits). */
  errorReportable: boolean;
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
  modelVariant: ModelVariant;
  recommendedModel: ModelRecommendation | null;
  theme: PlayerTheme;
  minimized: boolean;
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

/**
 * The first-run question. The size is what this download fetches (the pinned sizes of the files not
 * on disk yet), computed by the worker; it is a one-time download unless the files are deleted.
 */
export function consentPrompt(sizeBytes?: number): string {
  const size = sizeBytes === undefined || !Number.isFinite(sizeBytes) || sizeBytes <= 0 ? '' : `${formatMegabytes(sizeBytes)}, `;
  return `Download the voice (${size}one time)? Then it works offline.`;
}

export const BACKUP_SOURCE_TEXT = 'Still downloading from a backup source…';

export function downloadProgressText(loaded: number, total: number, bytesPerSecond?: number, backup = false): string {
  if (!Number.isFinite(total) || total <= 0) return backup ? BACKUP_SOURCE_TEXT : 'Downloading the voice…';
  // Whole megabytes, with the loaded count padded to the total's digit count using FIGURE SPACE
  // (U+2007, same advance as a digit under tabular-nums), so the text width never changes while the
  // download runs. A width change would re-center the whole player and make it flicker.
  const toMb = (bytes: number): number => Math.round(Math.max(0, bytes) / 1_000_000);
  const totalMb = String(toMb(total));
  const loadedMb = String(Math.min(toMb(loaded), Number(totalMb))).padStart(totalMb.length, '\u2007');
  if (backup) return `${BACKUP_SOURCE_TEXT} ${loadedMb} of ${totalMb} MB`;
  const rate = downloadRateText(loaded, total, bytesPerSecond);
  return `Downloading the voice, ${loadedMb} of ${totalMb} MB${rate === '' ? '' : ` · ${rate}`}`;
}

export function voiceLabelOf(lang: Lang, voiceId: string, variant: ModelVariant = 'nano'): string {
  const voice = getVoice(voiceId, variant, lang);
  return `${lang.toUpperCase()} · ${voice?.label ?? voiceId}`;
}

export function voiceAriaLabelOf(lang: Lang, voiceId: string, variant: ModelVariant = 'nano'): string {
  const voice = getVoice(voiceId, variant, lang);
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

/** Keeps the dragged bubble fully inside the viewport, on both axes. */
export function clampBubblePosition(
  position: PlayerPosition,
  size: number,
  viewportWidth: number,
  viewportHeight: number,
  margin = BUBBLE_MARGIN,
): PlayerPosition {
  const clamp = (value: number, max: number): number => {
    if (!Number.isFinite(value)) return margin;
    return Math.min(Math.max(margin, value), max);
  };
  const diameter = Math.max(0, size);
  return {
    x: clamp(position.x, Math.max(margin, viewportWidth - diameter - margin)),
    y: clamp(position.y, Math.max(margin, viewportHeight - diameter - margin)),
  };
}

/**
 * First-run bubble position: the bottom-right corner, inset from the viewport edges and clear of
 * the device's safe areas (notch, rounded corners, home indicator) when the page exposes them.
 */
export function defaultBubblePosition(
  viewportWidth: number,
  viewportHeight: number,
  size = BUBBLE_SIZE,
  inset = BUBBLE_INSET,
  safeArea: SafeAreaInsets = NO_SAFE_AREA,
): PlayerPosition {
  return clampBubblePosition(
    {
      x: viewportWidth - size - inset - safeArea.right,
      y: viewportHeight - size - inset - safeArea.bottom,
    },
    size,
    viewportWidth,
    viewportHeight,
  );
}

export function buildPlayerView(input: PlayerViewInput): PlayerView {
  const speed = clampSpeed(input.speed);
  const variant = input.modelVariant ?? 'nano';
  const voice = normalizeVoiceForLang(input.voiceByLang[input.lang], input.lang, variant);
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
      input.download.backup === true,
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
    downloadText,
    downloadFraction,
    notice: input.notice,
    errorMessage: input.error?.message ?? null,
    errorReportable: input.error?.code === 'network' || input.error?.code === 'engine',
    finished: input.finished,
    stopped: input.stopped,
    noContent: input.noContent,
    backToReading: input.autoScrollPaused,
    voiceLabel: voiceLabelOf(input.lang, voice, variant),
    voiceAriaLabel: voiceAriaLabelOf(input.lang, voice, variant),
    speed,
    speedLabel: formatSpeed(speed),
    lang: input.lang,
    langOverride: input.langOverride,
    voiceByLang: input.voiceByLang,
    modelVariant: variant,
    recommendedModel: input.recommendedModel ?? null,
    theme: input.theme,
    minimized: input.minimized,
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
