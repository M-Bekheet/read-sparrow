/**
 * Color math for the highlighter and the player theme.
 *
 * Everything here is pure and unit-tested: page backgrounds come in as CSS strings, highlight
 * colors come out as `rgba()` strings that are guaranteed to keep at least 3:1 contrast for the
 * marker (HL-5) on both light and dark pages. Highlight *fills* stay translucent on purpose: a
 * fill that reaches 3:1 on its own would hide the page text, so the contrast budget is spent on
 * the opaque accent ink used for the word underline.
 */

import { DEFAULT_HIGHLIGHT_COLOR } from '../../shared/highlight-colors';

export type ColorScheme = 'light' | 'dark';

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

export interface Rgba extends Rgb {
  /** 0..1 */
  a: number;
}

export const MIN_HIGHLIGHT_CONTRAST = 3;

/** Opaque fallbacks used when a page has no background color at all. */
export const LIGHT_BACKGROUND: Rgb = { r: 255, g: 255, b: 255 };
export const DARK_BACKGROUND: Rgb = { r: 23, g: 23, b: 27 };

const NAMED: Readonly<Record<string, Rgb>> = {
  black: { r: 0, g: 0, b: 0 },
  white: { r: 255, g: 255, b: 255 },
  transparent: { r: 0, g: 0, b: 0 },
};

function clampChannel(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(255, Math.max(0, Math.round(value)));
}

function parseChannel(part: string): number | null {
  const trimmed = part.trim();
  if (trimmed === '') return null;
  if (trimmed.endsWith('%')) {
    const percent = Number.parseFloat(trimmed.slice(0, -1));
    return Number.isFinite(percent) ? clampChannel((percent / 100) * 255) : null;
  }
  const value = Number.parseFloat(trimmed);
  return Number.isFinite(value) ? clampChannel(value) : null;
}

function parseAlpha(part: string | undefined): number {
  if (part === undefined) return 1;
  const trimmed = part.trim();
  const value = trimmed.endsWith('%')
    ? Number.parseFloat(trimmed.slice(0, -1)) / 100
    : Number.parseFloat(trimmed);
  if (!Number.isFinite(value)) return 1;
  return Math.min(1, Math.max(0, value));
}

/**
 * Parses the color forms computed styles produce: `rgb()`, `rgba()`, `#rgb`, `#rrggbb`,
 * `#rrggbbaa`, modern space-separated `rgb(0 0 0 / 50%)`, plus `transparent` and the two named
 * colors that show up in computed backgrounds. Returns null for anything unknown (including '').
 */
export function parseCssColor(value: string | null | undefined): Rgba | null {
  if (typeof value !== 'string') return null;
  const input = value.trim().toLowerCase();
  if (input === '') return null;

  const named = NAMED[input];
  if (named !== undefined) {
    return { ...named, a: input === 'transparent' ? 0 : 1 };
  }

  const hex = /^#([0-9a-f]{3,8})$/.exec(input);
  if (hex !== null) {
    const digits = hex[1];
    if (digits === undefined) return null;
    if (digits.length === 3 || digits.length === 4) {
      const [r, g, b, a] = digits.split('').map((digit) => Number.parseInt(digit + digit, 16));
      return {
        r: clampChannel(r ?? 0),
        g: clampChannel(g ?? 0),
        b: clampChannel(b ?? 0),
        a: a === undefined ? 1 : clampChannel(a) / 255,
      };
    }
    if (digits.length === 6 || digits.length === 8) {
      const r = Number.parseInt(digits.slice(0, 2), 16);
      const g = Number.parseInt(digits.slice(2, 4), 16);
      const b = Number.parseInt(digits.slice(4, 6), 16);
      const a = digits.length === 8 ? Number.parseInt(digits.slice(6, 8), 16) / 255 : 1;
      return { r, g, b, a };
    }
    return null;
  }

  const functional = /^rgba?\((.*)\)$/.exec(input);
  if (functional === null) return null;
  const body = functional[1];
  if (body === undefined) return null;

  const [channelPart, alphaPart] = body.includes(',')
    ? body.split(',', 4).reduce<[string, string | undefined]>(
        (acc, part, index) => {
          if (index < 3) acc[0] = `${acc[0]} ${part}`.trim();
          else acc[1] = part;
          return acc;
        },
        ['', undefined],
      )
    : [
        body
          .split('/')[0]
          ?.trim()
          .split(/\s+/)
          .slice(0, 3)
          .join(' ') ?? '',
        body.split('/')[1],
      ];

  const channels = channelPart.split(/[\s,]+/).filter(Boolean);
  if (channels.length < 3) return null;
  const r = parseChannel(channels[0] ?? '');
  const g = parseChannel(channels[1] ?? '');
  const b = parseChannel(channels[2] ?? '');
  if (r === null || g === null || b === null) return null;
  return { r, g, b, a: parseAlpha(alphaPart) };
}

export function relativeLuminance(color: Rgb): number {
  const channel = (value: number): number => {
    const normalized = clampChannel(value) / 255;
    return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b);
}

/** WCAG 2.x contrast ratio: 1 (identical) .. 21 (black on white). */
export function contrastRatio(a: Rgb, b: Rgb): number {
  const first = relativeLuminance(a);
  const second = relativeLuminance(b);
  const lighter = Math.max(first, second);
  const darker = Math.min(first, second);
  return (lighter + 0.05) / (darker + 0.05);
}

/** Composites `foreground` over an opaque `background` and returns the opaque result. */
export function compositeOver(foreground: Rgba, background: Rgb): Rgb {
  const alpha = Math.min(1, Math.max(0, foreground.a));
  return {
    r: clampChannel(foreground.r * alpha + background.r * (1 - alpha)),
    g: clampChannel(foreground.g * alpha + background.g * (1 - alpha)),
    b: clampChannel(foreground.b * alpha + background.b * (1 - alpha)),
  };
}

/** Linear sRGB blend; `t = 0` returns `from`, `t = 1` returns `to`. */
export function mix(from: Rgb, to: Rgb, t: number): Rgb {
  const amount = Math.min(1, Math.max(0, t));
  return {
    r: clampChannel(from.r + (to.r - from.r) * amount),
    g: clampChannel(from.g + (to.g - from.g) * amount),
    b: clampChannel(from.b + (to.b - from.b) * amount),
  };
}

export function cssColor(color: Rgba | Rgb): string {
  const alpha = 'a' in color ? color.a : 1;
  if (alpha >= 0.999) return `rgb(${clampChannel(color.r)} ${clampChannel(color.g)} ${clampChannel(color.b)})`;
  const rounded = Math.round(Math.min(1, Math.max(0, alpha)) * 1000) / 1000;
  return `rgba(${clampChannel(color.r)}, ${clampChannel(color.g)}, ${clampChannel(color.b)}, ${rounded})`;
}

/**
 * Nudges `ink` towards black or white just far enough to reach `min` contrast against `background`.
 * A color that already passes is returned unchanged. Reachability is guaranteed: for any
 * background at least one of black/white is >= 4.5:1.
 */
export function ensureContrast(ink: Rgb, background: Rgb, min = MIN_HIGHLIGHT_CONTRAST): Rgb {
  if (contrastRatio(ink, background) >= min) return ink;
  const target: Rgb =
    relativeLuminance(background) > 0.35 ? { r: 0, g: 0, b: 0 } : { r: 255, g: 255, b: 255 };
  let low = 0;
  let high = 1;
  for (let step = 0; step < 24; step += 1) {
    const middle = (low + high) / 2;
    if (contrastRatio(mix(ink, target, middle), background) >= min) high = middle;
    else low = middle;
  }
  return mix(ink, target, high);
}

export function schemeForBackground(background: Rgb | null, prefersDark = false): ColorScheme {
  if (background === null) return prefersDark ? 'dark' : 'light';
  return relativeLuminance(background) < 0.2 ? 'dark' : 'light';
}

export interface HighlightPalette {
  scheme: ColorScheme;
  /** Opaque accent used for the word underline; contrast vs the page background is >= 3:1. */
  ink: Rgba;
  /** Soft sentence wash. */
  sentenceFill: Rgba;
  /** Stronger word wash (only used when word timing is model-derived). */
  wordFill: Rgba;
}

/**
 * The Violet preset (the 1.0 default) keeps its hand-tuned pair below; every other color, the
 * yellow default included, goes through the generic derivation.
 */
const LIGHT_ACCENT: Rgb = { r: 67, g: 56, b: 202 };
const DEFAULT_BASE: Rgb = parseCssColor(DEFAULT_HIGHLIGHT_COLOR) ?? LIGHT_ACCENT;
const WHITE: Rgb = { r: 255, g: 255, b: 255 };

function sameRgb(a: Rgb, b: Rgb): boolean {
  return a.r === b.r && a.g === b.g && a.b === b.b;
}
const DARK_ACCENT: Rgb = { r: 196, g: 181, b: 253 };
const LIGHT_FILL: Rgb = { r: 99, g: 102, b: 241 };
const DARK_FILL: Rgb = { r: 139, g: 134, b: 255 };

/**
 * Builds a palette that stays legible on the given page background. `scheme` is normally derived
 * from the background; it is a parameter so tests and callers can force one.
 */
export function chooseHighlightPalette(
  background: Rgb,
  scheme?: ColorScheme,
  base?: Rgb | null,
): HighlightPalette {
  const resolved = scheme ?? schemeForBackground(background);
  const dark = resolved === 'dark';
  const chosen = base ?? DEFAULT_BASE;
  const custom = !sameRgb(chosen, LIGHT_ACCENT);
  // A color is lightened on dark pages (like the violet pair); ensureContrast then keeps the
  // underline at >= 3:1 whatever the user picked (the yellow default's underline becomes amber).
  const inkBase = custom ? (dark ? mix(chosen, WHITE, 0.55) : chosen) : dark ? DARK_ACCENT : LIGHT_ACCENT;
  const ink = ensureContrast(inkBase, background);
  const fill = custom ? (dark ? mix(chosen, WHITE, 0.25) : chosen) : dark ? DARK_FILL : LIGHT_FILL;
  // Light colors (yellow) barely show at the default opacity on white, and glare on dark pages,
  // where a bright wash eats the light text's contrast: scale the opacity by luminance both ways.
  const boost = !custom ? 1 : dark ? 1 / (1 + relativeLuminance(fill)) : 1 + relativeLuminance(chosen);
  return {
    scheme: resolved,
    ink: { ...ink, a: 1 },
    sentenceFill: { ...fill, a: (dark ? 0.24 : 0.14) * boost },
    wordFill: { ...fill, a: (dark ? 0.38 : 0.26) * boost },
  };
}

/** Contrast of the marker (word underline) against the page background; tested against HL-5. */
export function highlightContrast(palette: HighlightPalette, background: Rgb): number {
  return contrastRatio(palette.ink, background);
}

function backgroundColorOf(view: Window, element: Element): string {
  try {
    return view.getComputedStyle(element).backgroundColor ?? '';
  } catch {
    return '';
  }
}

/**
 * The element whose background shows behind `element`: its parent, or across a shadow root its
 * host, or above a same-origin frame's root element the frame element (a frame document without a
 * background is transparent).
 */
function composedParent(element: Element): Element | null {
  if (element.parentElement !== null) return element.parentElement;
  const parent = element.parentNode;
  if (parent !== null && parent.nodeType === 11) return (parent as ShadowRoot).host ?? null;
  if (parent !== null && parent.nodeType === 9) {
    try {
      return (parent as Document).defaultView?.frameElement ?? null;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Walks from `element` up to the first opaque background and composites any translucent layers on
 * top of it. When the page only has translucent backgrounds, they are composited over `fallback`
 * (the caller passes the `prefers-color-scheme` colour). Returns null when the page states no
 * background at all, so the caller can fall back to the media preference. Each element's style
 * comes from its own window (text in a same-origin frame).
 */
export function backgroundColorBehind(
  element: Element | null,
  document: Document,
  fallback: Rgb = LIGHT_BACKGROUND,
): Rgb | null {
  const view = document.defaultView;
  if (view === null) return null;
  const layers: Rgba[] = [];
  let current: Element | null = element;
  while (current !== null) {
    const parsed = parseCssColor(backgroundColorOf(current.ownerDocument.defaultView ?? view, current));
    if (parsed !== null && parsed.a > 0) {
      layers.push(parsed);
      if (parsed.a >= 0.999) break;
    }
    current = composedParent(current);
  }
  const bottom = layers[layers.length - 1];
  if (bottom === undefined) return null;
  let result = fallback;
  let index = layers.length - 1;
  if (bottom.a >= 0.999) {
    result = bottom;
    index -= 1;
  }
  for (; index >= 0; index -= 1) {
    const layer = layers[index];
    if (layer !== undefined) result = compositeOver(layer, result);
  }
  return result;
}
