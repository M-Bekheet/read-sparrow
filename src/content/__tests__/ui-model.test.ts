import { describe, expect, it } from 'vitest';
import { contrastRatio, parseCssColor } from '../highlight/color';
import {
  BUBBLE_SIZE,
  buildPlayerView,
  clampBubblePosition,
  clampPlayerLeft,
  consentPrompt,
  defaultBubblePosition,
  downloadProgressText,
  formatMegabytes,
  formatSpeed,
  stateAnnouncement,
  voiceAriaLabelOf,
  voiceLabelOf,
  type PlayerViewInput,
} from '../ui/model';
import { PLAYER_PALETTES } from '../ui/styles';

const baseInput: PlayerViewInput = {
  state: 'playing',
  showConsent: false,
  downloadSizeBytes: undefined,
  download: null,
  notice: null,
  error: null,
  finished: false,
  stopped: false,
  noContent: false,
  lang: 'en',
  langOverride: 'auto',
  voiceByLang: { en: 'eleanor', es: 'sofia' },
  speed: 1,
  autoScrollPaused: false,
  theme: 'light',
  minimized: false,
};

function color(value: string): { r: number; g: number; b: number } {
  const parsed = parseCssColor(value);
  if (parsed === null) throw new Error(`bad color ${value}`);
  return parsed;
}


describe('formatting', () => {
  it('formats speed with one decimal and clamps the range', () => {
    expect(formatSpeed(1)).toBe('1.0x');
    expect(formatSpeed(0.85)).toBe('0.9x');
    expect(formatSpeed(5)).toBe('3.0x');
  });

  it('formats download sizes in MB', () => {
    expect(formatMegabytes(92 * 1_000_000)).toBe('92 MB');
    expect(formatMegabytes(3.4 * 1_000_000)).toBe('3.4 MB');
    expect(formatMegabytes(0)).toBe('0 MB');
  });

  it('builds the consent prompt and progress text with the size', () => {
    expect(consentPrompt(326 * 1_000_000)).toBe('Download the voice (326 MB, one time)? Then it works offline.');
    expect(consentPrompt(undefined)).toBe('Download the voice (one time)? Then it works offline.');
    expect(downloadProgressText(12 * 1_000_000, 92 * 1_000_000)).toBe(
      'Downloading the voice, 12 of 92 MB',
    );
    // Same width at every point of the download (no player flicker).
    const total = 326 * 1_000_000;
    const widths = [0, 5, 50, 150, 326].map((mb) => downloadProgressText(mb * 1_000_000, total).length);
    expect(new Set(widths).size).toBe(1);
    expect(downloadProgressText(5 * 1_000_000, total)).toBe('Downloading the voice, \u2007\u20075 of 326 MB');
    expect(downloadProgressText(0, 0)).toBe('Downloading the voice…');
  });

  it('labels voices as language plus voice name', () => {
    expect(voiceLabelOf('en', 'eleanor')).toBe('EN · Eleanor');
    expect(voiceLabelOf('es', 'sofia')).toBe('ES · Sofia');
    expect(voiceLabelOf('en', 'unknown_voice')).toBe('EN · unknown_voice');
  });

  it('labels Mini voices and resolves cross-lingual ones in the requested language', () => {
    expect(voiceLabelOf('es', 'lucia', 'mini')).toBe('ES · Lucia');
    expect(voiceLabelOf('en', 'diana', 'mini')).toBe('EN · Diana');
    expect(voiceAriaLabelOf('es', 'lucia', 'mini')).toBe('Voice and language: Spanish, Lucia');
    expect(voiceAriaLabelOf('es', 'eleanor', 'mini')).toBe('Voice and language: Spanish, Eleanor');
    // Not a Nano voice: the raw id shows.
    expect(voiceLabelOf('es', 'lucia')).toBe('ES · lucia');
  });

  it('builds the view for the active model, mapping a voice of the other model to its default', () => {
    const input = {
      state: 'paused',
      showConsent: false,
      download: null,
      notice: null,
      error: null,
      finished: false,
      stopped: false,
      noContent: false,
      lang: 'es',
      langOverride: 'auto',
      voiceByLang: { en: 'eleanor', es: 'lucia' },
      speed: 1,
      autoScrollPaused: false,
      theme: 'light',
      minimized: false,
    } as const;
    expect(buildPlayerView({ ...input, modelVariant: 'mini' })).toMatchObject({ voiceLabel: 'ES · Lucia', modelVariant: 'mini' });
    expect(buildPlayerView(input)).toMatchObject({ voiceLabel: 'ES · Sofia', modelVariant: 'nano', recommendedModel: null });
  });

  it('clamps the dragged player inside the viewport', () => {
    expect(clampPlayerLeft(-100, 300, 1000)).toBe(8);
    expect(clampPlayerLeft(5000, 300, 1000)).toBe(692);
    expect(clampPlayerLeft(400, 300, 1000)).toBe(400);
    expect(clampPlayerLeft(Number.NaN, 300, 1000)).toBe(8);
    expect(clampPlayerLeft(0, 1200, 1000)).toBe(8);
  });

  it('clamps the dragged bubble inside the viewport on both axes', () => {
    expect(clampBubblePosition({ x: -100, y: 5000 }, BUBBLE_SIZE, 1000, 800)).toEqual({
      x: 8,
      y: 744,
    });
    expect(clampBubblePosition({ x: 500, y: 400 }, BUBBLE_SIZE, 1000, 800)).toEqual({
      x: 500,
      y: 400,
    });
    expect(clampBubblePosition({ x: 5000, y: -100 }, BUBBLE_SIZE, 1000, 800)).toEqual({
      x: 944,
      y: 8,
    });
    expect(
      clampBubblePosition({ x: Number.NaN, y: Number.POSITIVE_INFINITY }, BUBBLE_SIZE, 1000, 800),
    ).toEqual({ x: 8, y: 8 });
    // A bubble larger than the viewport still lands at a stable, visible corner.
    expect(clampBubblePosition({ x: 0, y: 0 }, BUBBLE_SIZE, 20, 20)).toEqual({ x: 8, y: 8 });
  });

  it('defaults the bubble to the bottom-right corner, clear of safe areas', () => {
    expect(defaultBubblePosition(1000, 800)).toEqual({ x: 936, y: 736 });
    expect(
      defaultBubblePosition(1000, 800, BUBBLE_SIZE, 16, {
        top: 0,
        right: 34,
        bottom: 21,
        left: 0,
      }),
    ).toEqual({ x: 902, y: 715 });
    // A tiny viewport keeps the bubble inside (clamped, not off screen).
    expect(defaultBubblePosition(100, 80)).toEqual({ x: 36, y: 16 });
  });
});

describe('buildPlayerView', () => {
  it('derives play/pause and spinner state from the playback state', () => {
    expect(buildPlayerView({ ...baseInput, state: 'playing' })).toMatchObject({
      playing: true,
      busy: false,
      primaryLabel: 'Pause',
    });
    expect(buildPlayerView({ ...baseInput, state: 'buffering' })).toMatchObject({
      playing: true,
      busy: true,
      primaryLabel: 'Pause',
    });
    expect(buildPlayerView({ ...baseInput, state: 'loadingModel' })).toMatchObject({
      busy: true,
    });
    expect(buildPlayerView({ ...baseInput, state: 'paused' })).toMatchObject({
      playing: false,
      primaryLabel: 'Play',
    });
    expect(buildPlayerView({ ...baseInput, state: 'finished', finished: true }).finished).toBe(true);
  });

  it('includes the voice, speed, consent, download and chip information', () => {
    const view = buildPlayerView({
      ...baseInput,
      state: 'downloadConsent',
      showConsent: true,
      downloadSizeBytes: 92 * 1_000_000,
      download: { loaded: 46 * 1_000_000, total: 92 * 1_000_000 },
      autoScrollPaused: true,
      notice: 'Slower mode',
      speed: 1.3,
      lang: 'es',
      theme: 'dark',
    });
    expect(view.showConsent).toBe(true);
    expect(view.consentText).toBe('Download the voice (92 MB, one time)? Then it works offline.');
    expect(view.downloadText).toBe('Downloading the voice, 46 of 92 MB');
    expect(view.downloadFraction).toBeCloseTo(0.5, 5);
    expect(view.backToReading).toBe(true);
    expect(view.notice).toBe('Slower mode');
    expect(view.voiceLabel).toBe('ES · Sofia');
    expect(view.speedLabel).toBe('1.3x');
    expect(view.theme).toBe('dark');
  });

  it('passes the minimized flag through to the view', () => {
    expect(buildPlayerView({ ...baseInput, minimized: true }).minimized).toBe(true);
    expect(buildPlayerView({ ...baseInput, minimized: false }).minimized).toBe(false);
  });
});

describe('stateAnnouncement', () => {
  it('announces meaningful state changes only', () => {
    expect(stateAnnouncement('playing', { stopped: false, errorMessage: null })).toBe('Playing');
    expect(stateAnnouncement('buffering', { stopped: false, errorMessage: null })).toBeNull();
    expect(stateAnnouncement('paused', { stopped: false, errorMessage: null })).toBe('Paused');
    expect(stateAnnouncement('finished', { stopped: false, errorMessage: null })).toBe('Finished');
    expect(stateAnnouncement('idle', { stopped: true, errorMessage: null })).toBe('Stopped');
    expect(stateAnnouncement('idle', { stopped: false, errorMessage: null })).toBeNull();
    expect(stateAnnouncement('error', { stopped: false, errorMessage: 'No network' })).toBe(
      'Error: No network',
    );
  });
});

describe('player palettes', () => {
  it('keeps text contrast at or above 4.5:1 in both themes (accessibility NFR)', () => {
    for (const palette of Object.values(PLAYER_PALETTES)) {
      const pairs: Array<[string, string]> = [
        [palette.fg, palette.bg],
        [palette.muted, palette.bg],
        [palette.accentFg, palette.accent],
        [palette.danger, palette.bg],
        [palette.ok, palette.bg],
        [palette.fg, palette.chip],
      ];
      for (const [foreground, background] of pairs) {
        expect(
          contrastRatio(color(foreground), color(background)),
          `${foreground} on ${background} in ${palette === PLAYER_PALETTES.light ? 'light' : 'dark'}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
