import { describe, expect, it } from 'vitest';
import {
  DEFAULT_HIGHLIGHT_COLOR,
  HIGHLIGHT_COLOR_PRESETS,
  highlightColorLabel,
  isHighlightColor,
  normalizeHighlightColor,
} from '../src/shared/highlight-colors';
import {
  DARK_BACKGROUND,
  LIGHT_BACKGROUND,
  MIN_HIGHLIGHT_CONTRAST,
  chooseHighlightPalette,
  compositeOver,
  contrastRatio,
  highlightContrast,
  parseCssColor,
} from '../src/content/highlight/color';

describe('highlight colors', () => {
  it('accepts only #rrggbb and lower-cases it', () => {
    expect(isHighlightColor('#a1B2c3')).toBe(true);
    expect(isHighlightColor('#abc')).toBe(false);
    expect(isHighlightColor('red')).toBe(false);
    expect(normalizeHighlightColor('#A1B2C3')).toBe('#a1b2c3');
    expect(normalizeHighlightColor(42)).toBe(DEFAULT_HIGHLIGHT_COLOR);
  });

  it('names presets and calls anything else custom', () => {
    expect(highlightColorLabel('#EAB308')).toBe('Yellow');
    expect(highlightColorLabel('#123456')).toBe('Custom');
    expect(HIGHLIGHT_COLOR_PRESETS[0]?.hex).toBe(DEFAULT_HIGHLIGHT_COLOR);
  });

  it('gives an unset color the default (yellow) palette', () => {
    const base = parseCssColor(DEFAULT_HIGHLIGHT_COLOR);
    expect(chooseHighlightPalette(LIGHT_BACKGROUND, 'light', base)).toEqual(
      chooseHighlightPalette(LIGHT_BACKGROUND, 'light'),
    );
    expect(chooseHighlightPalette(DARK_BACKGROUND, 'dark', base)).toEqual(
      chooseHighlightPalette(DARK_BACKGROUND, 'dark'),
    );
  });

  it('keeps the underline at 3:1 or more for every preset and a pale custom color', () => {
    const colors = [...HIGHLIGHT_COLOR_PRESETS.map((preset) => preset.hex), '#fffde0', '#101010'];
    for (const hex of colors) {
      const base = parseCssColor(hex);
      for (const [background, scheme] of [
        [LIGHT_BACKGROUND, 'light'],
        [DARK_BACKGROUND, 'dark'],
      ] as const) {
        const palette = chooseHighlightPalette(background, scheme, base);
        expect(highlightContrast(palette, background), `${hex} on ${scheme}`).toBeGreaterThanOrEqual(
          MIN_HIGHLIGHT_CONTRAST - 1e-6,
        );
      }
    }
  });

  it('uses the chosen color for the fill on light pages', () => {
    const palette = chooseHighlightPalette(LIGHT_BACKGROUND, 'light', parseCssColor('#eab308'));
    expect({ r: palette.wordFill.r, g: palette.wordFill.g, b: palette.wordFill.b }).toEqual({ r: 234, g: 179, b: 8 });
  });
});

describe('default highlight (marker yellow)', () => {
  it('keeps body text at AAA contrast under the word wash on light and dark pages', () => {
    const light = chooseHighlightPalette(LIGHT_BACKGROUND, 'light');
    const lightWord = compositeOver(light.wordFill, LIGHT_BACKGROUND);
    expect(contrastRatio({ r: 0x15, g: 0x20, b: 0x1b }, lightWord)).toBeGreaterThanOrEqual(7);
    const dark = chooseHighlightPalette(DARK_BACKGROUND, 'dark');
    const darkWord = compositeOver(dark.wordFill, DARK_BACKGROUND);
    expect(contrastRatio({ r: 0xe7, g: 0xef, b: 0xea }, darkWord)).toBeGreaterThanOrEqual(7);
  });
});
