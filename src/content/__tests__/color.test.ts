import { describe, expect, it } from 'vitest';
import {
  DARK_BACKGROUND,
  LIGHT_BACKGROUND,
  MIN_HIGHLIGHT_CONTRAST,
  backgroundColorBehind,
  chooseHighlightPalette,
  compositeOver,
  contrastRatio,
  cssColor,
  ensureContrast,
  highlightContrast,
  parseCssColor,
  relativeLuminance,
  schemeForBackground,
} from '../highlight/color';

function rgbOf(css: string): { r: number; g: number; b: number } {
  const parsed = parseCssColor(css);
  if (parsed === null) throw new Error(`unparsable ${css}`);
  return parsed;
}

describe('parseCssColor', () => {
  it('parses the rgb/rgba forms computed styles produce', () => {
    expect(parseCssColor('rgb(20, 20, 24)')).toEqual({ r: 20, g: 20, b: 24, a: 1 });
    expect(parseCssColor('rgba(10, 20, 30, 0.5)')).toEqual({ r: 10, g: 20, b: 30, a: 0.5 });
    expect(parseCssColor('rgb(10 20 30 / 25%)')).toEqual({ r: 10, g: 20, b: 30, a: 0.25 });
    expect(parseCssColor('rgba(0, 0, 0, 0)')).toEqual({ r: 0, g: 0, b: 0, a: 0 });
  });

  it('parses hex colors with and without alpha', () => {
    expect(parseCssColor('#fff')).toEqual({ r: 255, g: 255, b: 255, a: 1 });
    expect(parseCssColor('#102030')).toEqual({ r: 16, g: 32, b: 48, a: 1 });
    expect(parseCssColor('#10203080')?.a).toBeCloseTo(128 / 255, 3);
  });

  it('returns null for empty or unknown values', () => {
    expect(parseCssColor('')).toBeNull();
    expect(parseCssColor(undefined)).toBeNull();
    expect(parseCssColor('var(--page-bg)')).toBeNull();
  });
});

describe('contrast math', () => {
  it('reaches the expected extremes', () => {
    expect(contrastRatio({ r: 0, g: 0, b: 0 }, { r: 255, g: 255, b: 255 })).toBeCloseTo(21, 1);
    expect(contrastRatio({ r: 255, g: 255, b: 255 }, { r: 255, g: 255, b: 255 })).toBe(1);
    expect(relativeLuminance({ r: 255, g: 255, b: 255 })).toBeCloseTo(1, 5);
  });

  it('composites translucent layers over the background', () => {
    const result = compositeOver({ r: 0, g: 0, b: 0, a: 0.5 }, { r: 255, g: 255, b: 255 });
    expect(result).toEqual({ r: 128, g: 128, b: 128 });
  });

  it('nudges an accent just far enough to pass, and leaves passing colors alone', () => {
    const ink = { r: 120, g: 130, b: 255 };
    const adjusted = ensureContrast(ink, LIGHT_BACKGROUND, MIN_HIGHLIGHT_CONTRAST);
    expect(contrastRatio(adjusted, LIGHT_BACKGROUND)).toBeGreaterThanOrEqual(2.99);
    expect(ensureContrast({ r: 0, g: 0, b: 0 }, LIGHT_BACKGROUND)).toEqual({ r: 0, g: 0, b: 0 });
    const onDark = ensureContrast({ r: 20, g: 20, b: 20 }, DARK_BACKGROUND, MIN_HIGHLIGHT_CONTRAST);
    expect(contrastRatio(onDark, DARK_BACKGROUND)).toBeGreaterThanOrEqual(2.99);
  });

  it('chooses light/dark from the background and falls back to the media preference', () => {
    expect(schemeForBackground({ r: 250, g: 250, b: 250 })).toBe('light');
    expect(schemeForBackground({ r: 10, g: 10, b: 12 })).toBe('dark');
    expect(schemeForBackground(null, false)).toBe('light');
    expect(schemeForBackground(null, true)).toBe('dark');
  });
});

describe('highlight palette', () => {
  it('keeps the marker at 3:1 against light, dark, and mid backgrounds (HL-5)', () => {
    const backgrounds = [
      { r: 255, g: 255, b: 255 },
      { r: 245, g: 240, b: 230 },
      { r: 23, g: 23, b: 27 },
      { r: 40, g: 36, b: 30 },
      { r: 128, g: 128, b: 128 },
      { r: 12, g: 40, b: 80 },
    ];
    for (const background of backgrounds) {
      const palette = chooseHighlightPalette(background);
      expect(highlightContrast(palette, background)).toBeGreaterThanOrEqual(2.99);
      expect(palette.sentenceFill.a).toBeGreaterThan(0);
      expect(palette.sentenceFill.a).toBeLessThan(palette.wordFill.a);
    }
  });

  it('produces valid css', () => {
    expect(cssColor({ r: 1, g: 2, b: 3, a: 1 })).toBe('rgb(1 2 3)');
    expect(cssColor({ r: 1, g: 2, b: 3, a: 0.5 })).toBe('rgba(1, 2, 3, 0.5)');
  });

  it('derives the scheme from the background', () => {
    expect(chooseHighlightPalette({ r: 30, g: 30, b: 34 }).scheme).toBe('dark');
    expect(chooseHighlightPalette({ r: 250, g: 250, b: 250 }).scheme).toBe('light');
  });
});

describe('backgroundColorBehind', () => {
  it('walks up to the first opaque background', () => {
    const document = {
      defaultView: {
        getComputedStyle(element: { id: string }) {
          const color =
            element.id === 'outer'
              ? 'rgb(20, 30, 40)'
              : element.id === 'inner'
                ? 'rgba(255, 255, 255, 0.5)'
                : '';
          return { backgroundColor: color };
        },
      },
    } as unknown as Document;
    const inner = { id: 'inner', ownerDocument: document, parentElement: null } as unknown as Element;
    // The walk needs Element-shaped nodes with getComputedStyle-compatible ids.
    const root = { id: 'outer', ownerDocument: document, parentElement: null, parentNode: null } as unknown as Element;
    (inner as unknown as { parentElement: Element | null }).parentElement = root;
    expect(backgroundColorBehind(inner, document)).toEqual(
      compositeOver({ r: 255, g: 255, b: 255, a: 0.5 }, rgbOf('rgb(20, 30, 40)')),
    );
  });

  it('returns null only when the page states no background at all', () => {
    const document = {
      defaultView: { getComputedStyle: () => ({ backgroundColor: 'rgba(0, 0, 0, 0)' }) },
    } as unknown as Document;
    expect(
      backgroundColorBehind({ ownerDocument: document, parentElement: null, parentNode: null } as unknown as Element, document),
    ).toBeNull();
  });

  it('composites translucent-only backgrounds over the media-preference fallback', () => {
    const document = {
      defaultView: { getComputedStyle: () => ({ backgroundColor: 'rgba(0, 0, 0, 0.5)' }) },
    } as unknown as Document;
    expect(
      backgroundColorBehind(
        { ownerDocument: document, parentElement: null, parentNode: null } as unknown as Element,
        document,
        { r: 0, g: 0, b: 0 },
      ),
    ).toEqual({ r: 0, g: 0, b: 0 });
    expect(
      backgroundColorBehind(
        { ownerDocument: document, parentElement: null, parentNode: null } as unknown as Element,
        document,
        { r: 255, g: 255, b: 255 },
      ),
    ).toEqual({ r: 128, g: 128, b: 128 });
  });
});
