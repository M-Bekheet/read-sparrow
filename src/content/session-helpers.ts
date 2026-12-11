/**
 * Pure types and small browser-environment helpers split out of `session.ts` (which re-exports the
 * public ones): settings/option/snapshot types, toggle intent, notice text, the reading rect, theme
 * sampling and the SPA URL watcher. Nothing here touches audio, the model or session state.
 */

import type { NoticeKind, PlaybackError, PlaybackState } from '../shared/messages';
import type { LocalSettings, SyncSettings } from '../shared/settings';
import {
  DARK_BACKGROUND,
  LIGHT_BACKGROUND,
  backgroundColorBehind,
  schemeForBackground,
} from './highlight/color';
import type { HighlightApi } from './highlight/highlighter';
import { inTopViewport } from './scroll/frames';
import type { RectLike } from './scroll/math';
import type { PlayerTheme } from './ui/model';
import type { ContentTransport } from './transport';

export interface SessionSettings {
  sync: SyncSettings;
  local: LocalSettings;
}

export interface SessionOptions {
  document: Document;
  window: Window;
  settings: SessionSettings;
  transport: ContentTransport;
  /** Injectable persistence (tests); defaults to `chrome.storage` helpers. */
  saveSync?: (patch: Partial<SyncSettings>) => unknown;
  saveLocal?: (patch: Partial<LocalSettings>) => unknown;
  onTeardown?: () => void;
  /** Injectable URL source for the SPA-change watcher (tests). */
  getUrl?: () => string;
  now?: () => number;
  /** Test seam for the CSS Custom Highlight API. */
  highlightApi?: HighlightApi | null;
  /** Injectable extension version for bug reports (tests); defaults to the manifest's. */
  extensionVersion?: () => string;
}

/** Paused sessions keep their player for ten minutes (PRD: "until Stop, navigation, or 10 min"). */
export const IDLE_STOP_MS = 10 * 60 * 1000;
export const URL_POLL_MS = 1000;

/** Read-only session view exposed by the fake build for e2e assertions. */
export interface SessionSnapshot {
  active: boolean;
  state: PlaybackState;
  sessionId: string;
  generationId: number;
  sentenceId: string | null;
  sentenceIndex: number;
  finished: boolean;
  stopped: boolean;
  noContent: boolean;
  consent: boolean;
  error: PlaybackError | null;
  notice: string | null;
  /** Auto-scroll is suspended because the user scrolled ("Follow reading" is showing). */
  autoScrollPaused: boolean;
  playerVisible: boolean;
  statusText: string;
  sentences: Array<{ id: string; blockId: string; text: string }>;
}

/** What the action/shortcut toggle should do for a given visible state (UI-1). */
export type ToggleIntent = 'restart' | 'pause' | 'resume' | 'play' | 'consentNotice';

export function toggleIntent(
  state: PlaybackState,
  flags: { finished: boolean; stopped: boolean },
): ToggleIntent {
  if (flags.finished || flags.stopped) return 'restart';
  switch (state) {
    case 'playing':
    case 'buffering':
    case 'loadingModel':
      return 'pause';
    case 'paused':
      return 'resume';
    case 'downloadConsent':
      return 'consentNotice';
    default:
      return 'play';
  }
}

export function noticeText(kind: NoticeKind, message?: string): string | null {
  switch (kind) {
    case 'languageUnsupported':
      return 'Language not supported, reading as English.';
    case 'slowDevice':
      return 'This device may read slower than real time.';
    case 'engineReloaded':
      return 'Voice engine reloaded.';
    case 'sessionReplaced':
      return 'Stopped';
    case 'downloadStarted':
      return 'Downloading voice model…';
    case 'downloadConsent':
      return 'Download the voice model to start reading.';
    default:
      return message !== undefined && message !== '' ? message : null;
  }
}

function elementAt(document: Document, x: number, y: number): Element | null {
  try {
    return document.elementFromPoint(x, y);
  } catch {
    return null;
  }
}

/** Whether the page prefers a dark colour scheme (false without `matchMedia`). */
export function prefersDark(window: Window): boolean {
  try {
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
  } catch {
    return false;
  }
}

export function prefersReducedMotion(window: Window): boolean {
  try {
    return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  } catch {
    return false;
  }
}

/**
 * Player theme from the page background behind the player: the element at the top centre of the
 * viewport, or just below the player when that element is the player itself.
 */
export function samplePageTheme(
  window: Window,
  document: Document,
  playerBottom: number,
  isInsidePlayer: (element: Element) => boolean,
): PlayerTheme {
  const dark = prefersDark(window);
  const width = window.innerWidth;
  let element: Element | null = elementAt(document, Math.round(width / 2), 40);
  if (element !== null && isInsidePlayer(element)) {
    element = elementAt(document, Math.round(width / 2), playerBottom + 32);
  }
  const background = backgroundColorBehind(
    element ?? document.body,
    document,
    dark ? DARK_BACKGROUND : LIGHT_BACKGROUND,
  );
  return schemeForBackground(background, dark);
}

export interface UrlWatcher {
  start(): void;
  stop(): void;
}

/**
 * Detects SPA navigation under a session: polls the URL, and also checks on `popstate` and the
 * Navigation API's `navigate`. `onChange` fires once per changed URL while `isActive()`.
 */
export function createUrlWatcher(options: {
  window: Window;
  getUrl: () => string;
  isActive: () => boolean;
  onChange: () => void;
}): UrlWatcher {
  const { window, getUrl, isActive, onChange } = options;
  let timer: ReturnType<typeof setInterval> | null = null;
  let navigation: EventTarget | null = null;
  let urlAtStart = '';

  const check = (): void => {
    if (!isActive()) return;
    const url = getUrl();
    if (url === urlAtStart) return;
    urlAtStart = url;
    onChange();
  };

  return {
    start(): void {
      urlAtStart = getUrl();
      timer = setInterval(check, URL_POLL_MS);
      window.addEventListener('popstate', check);
      navigation = (window as Window & { navigation?: EventTarget }).navigation ?? null;
      navigation?.addEventListener('navigate', check);
    },
    stop(): void {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
      window.removeEventListener('popstate', check);
      navigation?.removeEventListener('navigate', check);
      navigation = null;
    },
  };
}


/**
 * The part of a sentence auto-scroll keeps in view, in the page's viewport (text in a same-origin
 * frame is offset by the frame's position). Usually its bounding box; when that is taller than half
 * the window (a sentence running from the bottom of one PDF column to the top of the next spans the
 * whole page), the first line, so the page doesn't jump to the gap between them.
 */
export function readingRect(range: Range, viewportHeight: number): RectLike {
  const bounding = range.getBoundingClientRect();
  const rect = bounding.height <= viewportHeight / 2 ? bounding : (range.getClientRects()[0] ?? bounding);
  return inTopViewport(rect, range.startContainer.ownerDocument);
}
