import { describe, expect, it } from 'vitest';
import { contrastRatio, parseCssColor } from '../highlight/color';
import {
  buildPlayerView,
  clampPlayerLeft,
  consentPrompt,
  downloadProgressText,
  formatMegabytes,
  formatSpeed,
  stateAnnouncement,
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
  voiceByLang: { en: 'af_heart', es: 'ef_dora' },
  speed: 1,
  autoScrollPaused: false,
  theme: 'light',
};

function color(value: string): { r: number; g: number; b: number } {
  const parsed = parseCssColor(value);
  if (parsed === null) throw new Error(`bad color ${value}`);
  return parsed;
}

describe('consent alternative', () => {
  it('labels the smaller model only when one is offered', () => {
    expect(buildPlayerView({ ...baseInput, showConsent: true }).consentAlternativeLabel).toBeNull();
    expect(
      buildPlayerView({ ...baseInput, showConsent: true, downloadAlternativeBytes: 92 * 1024 * 1024 }).consentAlternativeLabel,
    ).toBe('Smaller (92 MB)');
  });
});

describe('formatting', () => {
  it('formats speed with one decimal and clamps the range', () => {
    expect(formatSpeed(1)).toBe('1.0x');
    expect(formatSpeed(0.85)).toBe('0.9x');
    expect(formatSpeed(5)).toBe('3.0x');
  });

  it('formats download sizes in MB', () => {
    expect(formatMegabytes(92 * 1024 * 1024)).toBe('92 MB');
    expect(formatMegabytes(3.4 * 1024 * 1024)).toBe('3.4 MB');
    expect(formatMegabytes(0)).toBe('0 MB');
  });

  it('builds the consent prompt and progress text with the size', () => {
    expect(consentPrompt(326 * 1024 * 1024)).toBe('Download voice model (326 MB, one time)?');
    expect(consentPrompt(undefined)).toBe('Download voice model (one time)?');
    expect(downloadProgressText(12 * 1024 * 1024, 92 * 1024 * 1024)).toBe(
      'Downloading voice model, 12 of 92 MB',
    );
    // Same width at every point of the download (no player flicker).
    const total = 326 * 1024 * 1024;
    const widths = [0, 5, 50, 150, 326].map((mb) => downloadProgressText(mb * 1024 * 1024, total).length);
    expect(new Set(widths).size).toBe(1);
    expect(downloadProgressText(5 * 1024 * 1024, total)).toBe('Downloading voice model, \u2007\u20075 of 326 MB');
    expect(downloadProgressText(0, 0)).toBe('Downloading voice model…');
  });

  it('labels voices as language plus voice name', () => {
    expect(voiceLabelOf('en', 'af_heart')).toBe('EN · Heart');
    expect(voiceLabelOf('es', 'ef_dora')).toBe('ES · Dora');
    expect(voiceLabelOf('en', 'unknown_voice')).toBe('EN · unknown_voice');
  });

  it('clamps the dragged player inside the viewport', () => {
    expect(clampPlayerLeft(-100, 300, 1000)).toBe(8);
    expect(clampPlayerLeft(5000, 300, 1000)).toBe(692);
    expect(clampPlayerLeft(400, 300, 1000)).toBe(400);
    expect(clampPlayerLeft(Number.NaN, 300, 1000)).toBe(8);
    expect(clampPlayerLeft(0, 1200, 1000)).toBe(8);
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
      downloadSizeBytes: 92 * 1024 * 1024,
      download: { loaded: 46 * 1024 * 1024, total: 92 * 1024 * 1024 },
      autoScrollPaused: true,
      notice: 'Slower mode',
      speed: 1.3,
      lang: 'es',
      theme: 'dark',
    });
    expect(view.showConsent).toBe(true);
    expect(view.consentText).toBe('Download voice model (92 MB, one time)?');
    expect(view.downloadText).toBe('Downloading voice model, 46 of 92 MB');
    expect(view.downloadFraction).toBeCloseTo(0.5, 5);
    expect(view.backToReading).toBe(true);
    expect(view.notice).toBe('Slower mode');
    expect(view.voiceLabel).toBe('ES · Dora');
    expect(view.speedLabel).toBe('1.3x');
    expect(view.theme).toBe('dark');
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
