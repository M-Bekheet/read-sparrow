/**
 * Player stylesheet, adopted into the closed shadow root. Nothing here can leak into the page and
 * page CSS cannot reach the player (`all: initial` on the host, closed shadow tree, fixed stacking
 * context at the top of the page).
 *
 * Palette contrast (text >= 4.5:1) is asserted by unit tests; see `__tests__/ui-model.test.ts`.
 */

import type { PlayerTheme } from './model';

export interface PlayerPalette {
  bg: string;
  fg: string;
  muted: string;
  border: string;
  chip: string;
  chipHover: string;
  accent: string;
  accentFg: string;
  danger: string;
  ok: string;
  shadow: string;
}

export const PLAYER_PALETTES: Readonly<Record<PlayerTheme, PlayerPalette>> = {
  light: {
    bg: '#ffffff',
    fg: '#15201b',
    muted: '#4d5a53',
    border: '#d7dfda',
    chip: '#f0f5f2',
    chipHover: '#e2ebe6',
    accent: '#13704b',
    accentFg: '#ffffff',
    danger: '#a3190f',
    ok: '#146c43',
    shadow: '0 10px 30px rgba(16, 32, 26, 0.22), 0 2px 6px rgba(16, 32, 26, 0.14)',
  },
  dark: {
    bg: '#17211d',
    fg: '#e7efea',
    muted: '#b4c2bb',
    border: '#2f3d37',
    chip: '#1f2c27',
    chipHover: '#293a33',
    accent: '#5fdc98',
    accentFg: '#082116',
    danger: '#ffb4ab',
    ok: '#8fe3b0',
    shadow: '0 12px 32px rgba(0, 0, 0, 0.55), 0 2px 8px rgba(0, 0, 0, 0.4)',
  },
};

/** CSS custom properties for one theme, embedded into the stylesheet below. */
export function paletteVariables(theme: PlayerTheme): string {
  const palette = PLAYER_PALETTES[theme];
  return [
    `--bg: ${palette.bg};`,
    `--fg: ${palette.fg};`,
    `--muted: ${palette.muted};`,
    `--border: ${palette.border};`,
    `--chip: ${palette.chip};`,
    `--chip-hover: ${palette.chipHover};`,
    `--accent: ${palette.accent};`,
    `--accent-fg: ${palette.accentFg};`,
    `--danger: ${palette.danger};`,
    `--ok: ${palette.ok};`,
    `--shadow: ${palette.shadow};`,
  ].join('\n  ');
}

export const PLAYER_CSS = `
:host {
  all: initial;
  display: block;
  position: fixed;
  top: 12px;
  left: 50%;
  /* Without an explicit width a fixed box only gets the space right of "left" (half the
     viewport when centred) and the toolbar would wrap onto a second line. */
  width: max-content;
  max-width: calc(100vw - 16px);
  transform: translateX(-50%);
  z-index: 2147483647;
  /* macOS, Windows, then common Linux desktop fonts; every platform ends on a real sans-serif. */
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Ubuntu, Cantarell, "Noto Sans", "Helvetica Neue", Arial, sans-serif;
  font-size: 13px;
  line-height: 1.3;
  color-scheme: light;
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
}

*, *::before, *::after { box-sizing: border-box; }
[hidden] { display: none !important; }

.panel {
  ${paletteVariables('light')}
  cursor: grab;
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-width: min(780px, calc(100vw - 16px));
  padding: 4px;
  background: var(--bg);
  color: var(--fg);
  border: 1px solid var(--border);
  border-radius: 14px;
  box-shadow: var(--shadow);
  overflow: visible;
}
.panel:active { cursor: grabbing; }
.panel button, .panel input { cursor: pointer; }

.panel[data-theme="dark"] {
  color-scheme: dark;
  ${paletteVariables('dark')}
}

/* Minimized player: a free-floating circular bubble (48 px touch target). */
.bubble {
  ${paletteVariables('light')}
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 48px;
  height: 48px;
  color-scheme: light;
  color: var(--fg);
  cursor: grab;
  touch-action: none;
  -webkit-user-select: none;
  user-select: none;
  animation: ra-bubble-in 140ms ease-out;
}
.bubble:active { cursor: grabbing; }
.bubble[data-theme="dark"] {
  color-scheme: dark;
  ${paletteVariables('dark')}
}

.bubble-play {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  min-width: 44px;
  min-height: 44px;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: 50%;
  background: var(--accent);
  color: var(--accent-fg);
  box-shadow: var(--shadow);
  /* The play circle is the drag handle; a touch drag must not scroll the page. */
  touch-action: none;
}
.bubble-play:hover { filter: brightness(1.08); }
.bubble-play .icon { width: 20px; height: 20px; }
.bubble-play .spinner { display: block; }

.bubble-expand {
  position: absolute;
  top: -6px;
  right: -6px;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: 50%;
  background: var(--bg);
  color: var(--fg);
}
/* A small visual button with a full-size hit area, so the touch target stays >= 32 px. */
.bubble-expand::after {
  content: "";
  position: absolute;
  inset: -6px;
}
.bubble-expand:hover { background: var(--chip-hover); }
.bubble-expand .icon { width: 12px; height: 12px; }

@keyframes ra-bubble-in {
  from { opacity: 0; transform: scale(0.92); }
  to { opacity: 1; transform: none; }
}

/* Zero-size probe: computed padding carries the device's safe-area insets. */
.safe-area-probe {
  position: fixed;
  top: 0;
  left: 0;
  width: 0;
  height: 0;
  visibility: hidden;
  pointer-events: none;
  padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);
}

.row {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-wrap: nowrap;
  gap: 2px;
  padding: 1px;
}

button {
  font: inherit;
  color: inherit;
  margin: 0;
  cursor: pointer;
  -webkit-appearance: none;
  appearance: none;
  touch-action: manipulation;
}

button:focus-visible,
input:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.icon {
  width: 18px;
  height: 18px;
  display: block;
  pointer-events: none;
}

.toolbar-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  min-width: 32px;
  min-height: 32px;
  padding: 0;
  border: 0;
  border-radius: 9px;
  background: transparent;
  color: var(--fg);
}
.toolbar-button:hover { background: var(--chip-hover); }
.toolbar-button:active { transform: translateY(1px); }

/* Window controls: smaller, quieter buttons pinned to the end of the bar. */
.window-controls {
  display: inline-flex;
  align-items: center;
  gap: 0;
  margin-left: 4px;
  padding-left: 4px;
  border-left: 1px solid var(--border);
}
.window-controls .toolbar-button {
  width: 30px;
  height: 30px;
  color: var(--muted);
}
.window-controls .toolbar-button:hover { color: var(--fg); }
.window-controls .toolbar-button.close:hover { color: var(--danger); }
.window-controls .icon { width: 16px; height: 16px; }

.play {
  width: 40px;
  height: 40px;
  border-radius: 50%;
  background: var(--accent);
  color: var(--accent-fg);
}
.play:hover { background: var(--accent); filter: brightness(1.08); }

.play .icon { width: 20px; height: 20px; }
/* Exactly one glyph at a time; the player toggles them with the hidden attribute. */
.play .spinner { display: block; }

.spinner {
  flex: none;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  border: 2px solid currentColor;
  border-top-color: transparent;
  animation: ra-spin 0.8s linear infinite;
}

@keyframes ra-spin { to { transform: rotate(360deg); } }

.chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  min-height: 32px;
  max-width: 190px;
  padding: 0 11px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--chip);
  color: var(--fg);
  font-size: 12.5px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.chip:hover { background: var(--chip-hover); }
.chip[aria-expanded="true"] { border-color: var(--accent); }

.speed-chip { min-width: 58px; justify-content: center; }

.divider {
  width: 1px;
  height: 20px;
  background: var(--border);
  margin: 0 3px;
}

.area {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 5px 8px;
  font-size: 12.5px;
  color: var(--muted);
  text-align: center;
}
.area.strong { color: var(--fg); }
.area.error { color: var(--danger); }
.area.ok { color: var(--ok); }

/* First-run prompt: Nano / Mini choice. */
.consent-choices {
  display: inline-flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 6px;
}
.pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 28px;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--chip);
  color: var(--fg);
  font-size: 12.5px;
  font-weight: 500;
}
.pill:hover { background: var(--chip-hover); }
.pill[aria-checked="true"] { border-color: var(--accent); box-shadow: inset 0 0 0 1px var(--accent); font-weight: 600; }
.pill-badge {
  padding: 0 6px;
  border-radius: 999px;
  background: var(--accent);
  color: var(--accent-fg);
  font-size: 11px;
  font-weight: 600;
}
.consent-hint { flex-basis: 100%; font-size: 12px; color: var(--muted); }
.consent-hint[hidden] { display: none; }

.action {
  height: 32px;
  min-height: 32px;
  padding: 0 11px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--chip);
  color: var(--fg);
  font-size: 12.5px;
  font-weight: 600;
}
.action:hover { background: var(--chip-hover); }
.action.primary {
  background: var(--accent);
  color: var(--accent-fg);
  border-color: transparent;
}
.action.primary:hover { filter: brightness(1.08); background: var(--accent); }
/* "Report a problem": a quiet text link next to Try again. */
.action.link {
  border-color: transparent;
  background: transparent;
  color: var(--fg);
  font-weight: 500;
  text-decoration: underline;
  text-underline-offset: 2px;
}
.action.link:hover { background: var(--chip-hover); }

.progress-track {
  position: relative;
  width: 150px;
  max-width: 45vw;
  height: 6px;
  border-radius: 999px;
  background: var(--chip-hover);
  overflow: hidden;
}
.progress-text {
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.progress-fill {
  position: absolute;
  inset: 0 auto 0 0;
  width: 0%;
  background: var(--accent);
  border-radius: 999px;
  transition: width 120ms linear;
}

.popover {
  position: absolute;
  top: calc(100% + 8px);
  /* Right-anchored so a player dragged to either viewport edge never pushes the menu off screen. */
  right: 6px;
  left: auto;
  transform: none;
  z-index: 3;
  width: min(340px, calc(100vw - 24px));
  max-height: min(60vh, 420px);
  overflow: auto;
  padding: 10px;
  background: var(--bg);
  color: var(--fg);
  border: 1px solid var(--border);
  border-radius: 12px;
  box-shadow: var(--shadow);
}

.menu-title {
  margin: 0 0 6px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--muted);
}

.lang-row {
  display: flex;
  gap: 4px;
  margin-bottom: 8px;
}
.lang-option {
  flex: 1;
  height: 32px;
  min-height: 32px;
  padding: 0 6px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--chip);
  color: var(--fg);
  font-size: 12px;
  font-weight: 600;
}
.lang-option[aria-pressed="true"] {
  background: var(--accent);
  border-color: transparent;
  color: var(--accent-fg);
}

.menu-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  height: 32px;
  min-height: 32px;
  padding: 0 8px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--fg);
  font-size: 13px;
  text-align: left;
}
.voice-row { display: flex; align-items: center; gap: 2px; }
.voice-row .menu-item { flex: 1 1 auto; width: auto; min-width: 0; }
.preview-voice {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--muted);
}
.preview-voice:hover { background: var(--chip-hover); color: var(--fg); }
.preview-voice svg { width: 14px; height: 14px; }
.menu-item:hover { background: var(--chip-hover); }
.menu-item[aria-checked="true"] { font-weight: 700; }
.menu-item .check { width: 16px; height: 16px; color: var(--accent); visibility: hidden; }
.menu-item[aria-checked="true"] .check { visibility: visible; }
.menu-meta { color: var(--muted); font-size: 11.5px; font-weight: 500; }
/* The gender and the check icon (a block-level svg) on one line at the row's end. */
.menu-item > .menu-meta { display: inline-flex; align-items: center; gap: 8px; }
.more {
  width: 100%;
  height: 32px;
  margin-top: 4px;
  border: 0;
  border-top: 1px solid var(--border);
  border-radius: 0;
  background: transparent;
  color: var(--accent);
  font-size: 12.5px;
  font-weight: 600;
  text-align: left;
  padding: 0 8px;
}
.more:hover { background: var(--chip-hover); }

.speed-value {
  font-size: 20px;
  font-weight: 700;
  text-align: center;
  margin: 2px 0 6px;
}

.slider-row { display: flex; align-items: center; gap: 8px; }
.slider-row input[type="range"] {
  flex: 1;
  accent-color: var(--accent);
  height: 32px;
  margin: 0;
}
.edge-label { color: var(--muted); font-size: 11px; }

.ticks {
  position: relative;
  height: 16px;
  margin: 0 22px;
  color: var(--muted);
  font-size: 10.5px;
}
.tick { position: absolute; transform: translateX(-50%); top: 0; }

.back-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  min-height: 32px;
  padding: 0 14px 0 10px;
  border: 1px solid var(--accent);
  border-radius: 999px;
  background: var(--chip);
  color: var(--fg);
  font-size: 12.5px;
  font-weight: 600;
}
.back-chip .icon { width: 16px; height: 16px; color: var(--accent); }
.back-chip:hover { background: var(--chip-hover); }

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  clip-path: inset(50%);
  white-space: nowrap;
  border: 0;
}

/* Compact pill on narrow windows (UI-3) and at large zoom levels. */
.panel.collapsed .toolbar-button.previous,
.panel.collapsed .toolbar-button.next,
.panel.collapsed .voice-chip,
.panel.collapsed .speed-chip,
.panel.collapsed .divider,
.panel.collapsed .popover {
  display: none !important;
}
.panel.collapsed { border-radius: 999px; }
.panel.collapsed .row { gap: 6px; }

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: 0.001ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.001ms !important;
    scroll-behavior: auto !important;
  }
}

@media (forced-colors: active) {
  .panel { border: 1px solid CanvasText; }
  .play, .action.primary, .lang-option[aria-pressed="true"] { border: 1px solid ButtonText; }
  .bubble-play, .bubble-expand { border: 1px solid ButtonText; }
}
`;
