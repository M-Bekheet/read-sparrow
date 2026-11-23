/**
 * Highlight color choices (Settings → Reading). The stored value is always a `#rrggbb` string so a
 * custom color and a preset are the same shape; the presets are only shortcuts in the UI.
 * The highlighter derives the translucent fills and a contrast-safe underline from it per page
 * background (src/content/highlight/color.ts), so any color stays readable on light and dark pages.
 */

export interface HighlightColorPreset {
  hex: string;
  label: string;
}

/** The first preset is the default (the highlighter's original violet). */
export const HIGHLIGHT_COLOR_PRESETS: readonly HighlightColorPreset[] = [
  { hex: '#4338ca', label: 'Violet' },
  { hex: '#eab308', label: 'Yellow' },
  { hex: '#16a34a', label: 'Green' },
  { hex: '#0284c7', label: 'Blue' },
  { hex: '#db2777', label: 'Pink' },
  { hex: '#ea580c', label: 'Orange' },
];

export const DEFAULT_HIGHLIGHT_COLOR = '#4338ca';

export function isHighlightColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
}

/** Lower-cased `#rrggbb`, or the default for anything else. */
export function normalizeHighlightColor(value: unknown): string {
  return isHighlightColor(value) ? value.toLowerCase() : DEFAULT_HIGHLIGHT_COLOR;
}

export function highlightColorLabel(hex: string): string {
  const preset = HIGHLIGHT_COLOR_PRESETS.find((entry) => entry.hex === hex.toLowerCase());
  return preset?.label ?? 'Custom';
}
