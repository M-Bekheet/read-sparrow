/**
 * One reading session on one page.
 *
 * Owns the extraction result, its `SegmentMap`, the highlighter, auto-scroll, double-click seek,
 * the player and the transport to the playback controller. It never keeps playback truth: state,
 * positions and download progress come in as `OffscreenEvent`s, commands go out with the current
 * `(sessionId, generationId)` scope.
 *
 * Teardown (stop, pagehide, SPA URL change, permanent port loss) removes every listener, highlight,
 * adopted stylesheet and the player host (PB-3, ER-7).
 */

import { READER_PAGE, isReaderUrl } from '../shared/pdf-reader';
import { getVoice, normalizeVoiceForLang, type Lang } from '../shared/languages';
import type {
  ContentCommand,
  DownloadProgressMessage,
  NoticeKind,
  NoticeMessage,
  OffscreenEvent,
  PlaybackError,
  PlaybackState,
  PositionMessage,
  SessionSentence,
  StateMessage,
} from '../shared/messages';
import { createSessionId } from '../shared/ids';
import { OPEN_OPTIONS_CHANNEL } from '../shared/control';
import { browserVersion, issueUrl, isSuccessfulSession, shouldShowRatingPrompt, storeUrl } from '../shared/feedback';
import {
  clampSpeed,
  getLocalSettings,
  onSyncSettingsChanged,
  setLocalSettings,
  setSyncSettings,
  type LangOverride,
  type LocalSettings,
  type SyncSettings,
} from '../shared/settings';
import { extract, type Extraction, type Sentence } from './text';
import { focusChain, sameOriginFrameDocuments } from './text/embedded';
import { Highlighter, type HighlightApi } from './highlight/highlighter';
import {
  DARK_BACKGROUND,
  LIGHT_BACKGROUND,
  backgroundColorBehind,
  schemeForBackground,
} from './highlight/color';
import { AutoScroll } from './scroll/auto-scroll';
import { inTopViewport } from './scroll/frames';
import type { RectLike } from './scroll/math';
import { DoubleClickSeek, wordBoundsAt } from './seek/dblclick';
import { firstSentenceOnScreen, type StartPoint } from './read-from-here';
import { Player, type PlayerAction } from './ui/player';
import { buildPlayerView, formatSpeed, type PlayerTheme } from './ui/model';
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

type WithoutScope<T> = T extends unknown ? Omit<T, 'sessionId' | 'generationId'> : never;
type CommandPayload = WithoutScope<ContentCommand>;

/** Paused sessions keep their player for ten minutes (PRD: "until Stop, navigation, or 10 min"). */
export const IDLE_STOP_MS = 10 * 60 * 1000;
const URL_POLL_MS = 1000;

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

const ONCE_NOTICES: ReadonlySet<NoticeKind> = new Set<NoticeKind>([
  'languageUnsupported',
  'slowDevice',
  'engineReloaded',
]);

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

interface StartAt {
  startSentence: number;
  startChar: number;
}

const TOP: StartAt = { startSentence: 0, startChar: 0 };

function onScreenStart(extraction: Extraction): StartAt | null {
  const index = firstSentenceOnScreen(extraction);
  return index === null ? null : { startSentence: index, startChar: 0 };
}

/** Where a session started from `from` should begin inside `extraction`, or null. */
function startAt(extraction: Extraction, from: Exclude<StartPoint, { kind: 'viewport' }>): StartAt | null {
  if (extraction.sentences.length === 0) return null;
  const at = extraction.segmentMap.locateRange(from.range);
  if (at === null) return null;
  const index = extraction.sentences.findIndex((sentence) => sentence.id === at.sentenceId);
  if (index < 0) return null;
  if (from.kind === 'element') {
    // A right-clicked element is only known as a whole (a long paragraph, or a container such as
    // the article). When it starts above the screen, start with what is on screen inside it.
    const screen = onScreenStart(extraction);
    if (screen !== null && screen.startSentence > index) return screen;
  }
  return { startSentence: index, startChar: at.charOffset };
}

function elementAt(document: Document, x: number, y: number): Element | null {
  try {
    return document.elementFromPoint(x, y);
  } catch {
    return null;
  }
}

function ownSelectionRange(document: Document): Range | null {
  const selection = document.getSelection();
  if (selection === null || selection.isCollapsed || selection.rangeCount === 0) return null;
  if (selection.toString().trim() === '') return null;
  return selection.getRangeAt(0);
}

/**
 * The selection the user made last: the one in the innermost focused document that has one.
 * Selecting text in a same-origin frame focuses the frame while the page keeps its own older
 * selection, so the page's counts only when focus is in the page or the frames have none.
 * `where`: 'page' or 'frame' when the caller knows which one was used ("Read from here" is told
 * the frame the menu was opened in).
 */
export function selectionRange(document: Document, where: 'any' | 'page' | 'frame' = 'any'): Range | null {
  if (where === 'page') return ownSelectionRange(document);
  const { documents } = focusChain(document);
  const outermost = where === 'frame' ? 1 : 0;
  for (let index = documents.length - 1; index >= outermost; index -= 1) {
    const range = ownSelectionRange(documents[index] as Document);
    if (range !== null) return range;
  }
  return null;
}

function selectionStart(document: Document): StartPoint | null {
  const range = selectionRange(document);
  return range === null ? null : { kind: 'selection', range };
}

/** States in which a new position is a seek inside the running session (as the controller sees it). */
const SEEKABLE_STATES: ReadonlySet<PlaybackState> = new Set(['playing', 'buffering', 'paused', 'loadingModel']);

export class Session {
  private readonly document: Document;
  private readonly window: Window;
  private readonly settings: SessionSettings;
  private readonly transport: ContentTransport;
  private readonly saveSync: (patch: Partial<SyncSettings>) => unknown;
  private readonly saveLocal: (patch: Partial<LocalSettings>) => unknown;
  private readonly onTeardown: (() => void) | undefined;
  private readonly getUrl: () => string;
  private readonly extensionVersion: () => string;
  private readonly now: () => number;
  private readonly highlightApi: HighlightApi | null | undefined;

  private active = false;
  private player: Player | null = null;
  private highlighter: Highlighter | null = null;
  private autoScroll: AutoScroll | null = null;
  private readonly seek: DoubleClickSeek;

  private extraction: Extraction | null = null;
  private sentencesById = new Map<string, Sentence>();
  private sessionId = createSessionId();
  private generationId = 0;
  private sessionStarted = false;
  private state: PlaybackState = 'idle';
  private hadState = false;
  private finished = false;
  private stopped = false;
  private noContent = false;
  private consent = false;
  private consentAnswered = false;
  private download: { loaded: number; total: number; bytesPerSecond?: number; backup?: boolean } | null = null;
  private downloadSizeBytes: number | undefined;
  /** Rating prompt bookkeeping: time heard in this session and whether it already counted. */
  private playingSince: number | null = null;
  private listenedMs = 0;
  private sessionCounted = false;
  private ratingPrompt = false;
  private error: PlaybackError | null = null;
  private notice: string | null = null;
  private noticeTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly noticeSeen = new Set<NoticeKind>();
  private activeSentenceId: string | null = null;
  private pendingSelectionClear: string | null = null;
  private readonly skippedSentences = new Set<string>();
  private autoScrollPaused = false;
  private theme: PlayerTheme = 'light';
  private playerBottom = 0;
  private awaitingSelection = false;
  private selectionListener: (() => void) | null = null;

  private offEvent: (() => void) | null = null;
  private offDisconnect: (() => void) | null = null;
  private offSettings: (() => void) | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private urlTimer: ReturnType<typeof setInterval> | null = null;
  private navigation: EventTarget | null = null;
  private urlAtStart = '';

  constructor(options: SessionOptions) {
    this.document = options.document;
    this.window = options.window;
    this.settings = options.settings;
    this.transport = options.transport;
    this.saveSync = options.saveSync ?? ((patch) => setSyncSettings(patch));
    this.saveLocal = options.saveLocal ?? ((patch) => setLocalSettings(patch));
    this.onTeardown = options.onTeardown;
    this.getUrl = options.getUrl ?? (() => this.window.location.href);
    this.extensionVersion = options.extensionVersion ?? (() => chrome.runtime.getManifest().version);
    this.now = options.now ?? (() => Date.now());
    this.highlightApi = options.highlightApi;
    this.seek = new DoubleClickSeek({
      document: this.document,
      segmentMap: () => this.extraction?.segmentMap ?? null,
      playerHost: () => this.player?.hostElement ?? null,
      frames: () => sameOriginFrameDocuments(this.document),
      onSeek: (request) => this.handleSeek(request.sentenceId, request.charOffset, request.range),
    });
  }

  isActive(): boolean {
    return this.active;
  }

  get playerHost(): HTMLElement | null {
    return this.player?.hostElement ?? null;
  }

  /** The mounted player (test/diagnostics access; the page cannot reach its closed shadow root). */
  get playerUi(): Player | null {
    return this.player;
  }

  /**
   * Starts a session: mount the UI, then read the page (or offer the no-content actions). It starts
   * at `from` ("Read from here") or else at the selection, if any.
   */
  start(from?: StartPoint): void {
    if (this.active) return;
    this.active = true;
    this.offEvent = this.transport.onEvent(this.handleEvent);
    this.offDisconnect = this.transport.onDisconnect(() => this.teardown({ notify: false }));
    // Settings changed in the options page or another tab apply to this live session too.
    this.offSettings = onSyncSettingsChanged((settings) => this.applyExternalSettings(settings));

    // Extract before any of our DOM exists, so page work never sees the player host.
    const prepared = this.prepare(from ?? selectionStart(this.document));

    this.player = new Player({
      document: this.document,
      window: this.window,
      position: this.settings.local.playerPosition,
      bubblePosition: this.settings.local.bubblePosition,
      onAction: (action) => this.handlePlayerAction(action),
      topInset: () => this.topInset(),
    });
    this.player.mount();
    this.playerBottom = this.coveredTop();
    this.theme = this.sampleTheme();

    this.autoScroll = new AutoScroll({
      window: this.window,
      getMetrics: () => ({
        viewportHeight: this.window.innerHeight,
        playerBottom: this.playerBottom,
      }),
      scrollTo: (top, behavior) => this.window.scrollTo({ top, behavior }),
      onSuspendedChange: (suspended) => {
        this.autoScrollPaused = suspended;
        this.render();
      },
      prefersReducedMotion: () => this.prefersReducedMotion(),
      now: this.now,
    });
    this.autoScroll.attach();
    this.autoScroll.setEnabled(this.settings.sync.autoScroll);

    this.window.addEventListener('resize', this.handleResize);
    this.window.addEventListener('pagehide', this.handlePageHide, true);
    this.watchUrl();

    if (prepared.extraction.sentences.length === 0) {
      this.showNoContent();
      return;
    }
    this.beginSession(prepared.extraction, prepared.startSentence, prepared.startChar);
  }

  /** UI-1 toggle semantics: playing → pause, paused → resume, finished/stopped → start again. */
  toggle(): void {
    if (!this.active) return;
    switch (toggleIntent(this.state, { finished: this.finished, stopped: this.stopped })) {
      case 'restart':
        this.restart();
        break;
      case 'pause':
        this.send({ type: 'pause' });
        break;
      case 'resume':
        this.send({ type: 'resume' });
        break;
      case 'consentNotice':
        this.player?.announce('Download the voice model to start reading');
        break;
      case 'play':
        // A stopped session has no controller scope left (PB-6 replaced tab); Play starts over.
        if (this.stopped) {
          this.finished = false;
          this.restart();
          break;
        }
        this.send({ type: 'play' });
        break;
    }
  }

  /** Removes every trace of the session from the page. Safe to call more than once. */
  teardown(options: { notify: boolean }): void {
    if (!this.active) return;
    this.active = false;
    if (options.notify && this.sessionStarted) this.send({ type: 'stop' });

    this.stopIdleTimer();
    this.stopUrlWatch();
    this.cancelSelectionWait();
    this.clearNoticeTimer();
    this.offEvent?.();
    this.offEvent = null;
    this.offDisconnect?.();
    this.offDisconnect = null;
    this.offSettings?.();
    this.offSettings = null;
    this.transport.close();

    this.seek.detach();
    this.autoScroll?.destroy();
    this.autoScroll = null;
    this.autoScrollPaused = false;
    this.highlighter?.destroy();
    this.highlighter = null;
    this.player?.destroy();
    this.player = null;
    this.extraction = null;
    this.sentencesById.clear();
    this.activeSentenceId = null;
    this.pendingSelectionClear = null;

    this.window.removeEventListener('resize', this.handleResize);
    this.window.removeEventListener('pagehide', this.handlePageHide, true);
    this.onTeardown?.();
  }

  // --- events from the controller -------------------------------------------------------------

  readonly handleEvent = (event: OffscreenEvent): void => {
    if (!this.active) return;
    if (event.sessionId !== this.sessionId) return;
    if (event.type === 'resync') {
      // The offscreen document was recreated and lost the session: send it again from here.
      this.handleResync();
      return;
    }
    if (event.generationId < this.generationId) return;
    this.generationId = event.generationId;

    switch (event.type) {
      case 'state':
        this.handleState(event);
        break;
      case 'position':
        this.handlePosition(event);
        break;
      case 'downloadProgress':
        this.handleDownloadProgress(event);
        break;
      case 'notice':
        this.handleNotice(event);
        break;
    }
  };

  private handleResync(): void {
    const extraction = this.extraction;
    if (extraction === null) return;
    // "Read again" after the controller went away starts from the top, like the finished flow.
    const index =
      this.finished || this.state === 'finished'
        ? 0
        : extraction.sentences.findIndex((sentence) => sentence.id === this.activeSentenceId);
    this.beginSession(extraction, Math.max(0, index), 0);
  }

  private handleState(message: StateMessage): void {
    this.state = message.state;
    this.trackListening(message.state === 'playing', message.state === 'finished');
    if (message.state !== 'idle') this.hadState = true;
    // A later playback state supersedes the finished/stopped overlay (e.g. Read again).
    if (message.state !== 'finished') this.finished = false;
    if (message.state !== 'idle') this.stopped = false;
    if (message.state !== 'downloadConsent') this.consentAnswered = false;
    this.error = message.error ?? null;
    this.consent = message.state === 'downloadConsent' && !this.consentAnswered;
    if (message.downloadSizeBytes !== undefined && message.downloadSizeBytes > 0) {
      this.downloadSizeBytes = message.downloadSizeBytes;
    }

    switch (message.state) {
      case 'finished':
        this.finished = true;
        this.stopped = false;
        this.download = null;
        this.highlighter?.clear();
        this.autoScroll?.reset();
        this.stopIdleTimer();
        break;
      case 'idle':
        if (this.hadState) {
          this.stopped = true;
          this.finished = false;
          this.highlighter?.clear();
        }
        this.download = null;
        this.stopIdleTimer();
        break;
      case 'paused':
        this.startIdleTimer();
        break;
      case 'error':
        this.download = null;
        this.stopIdleTimer();
        break;
      case 'downloadConsent':
        this.download = null;
        break;
      case 'playing':
      case 'buffering':
        this.stopIdleTimer();
        if (message.state === 'playing') this.download = null;
        break;
      default:
        break;
    }

    // State announcements happen in `Player.render` (only on actual state changes).
    this.render();
  }

  /**
   * Counts this session toward the rating prompt once it finished or played for a minute (wall
   * time in the playing state). Runs on state changes and position ticks.
   */
  private trackListening(playing: boolean, finished: boolean): void {
    const now = Date.now();
    if (this.playingSince !== null) {
      this.listenedMs += now - this.playingSince;
      this.playingSince = null;
    }
    if (playing) this.playingSince = now;
    if (this.sessionCounted) return;
    if (!isSuccessfulSession({ finished, listenedSeconds: this.listenedMs / 1000 })) return;
    this.sessionCounted = true;
    void this.countSuccessfulSession();
  }

  /** The store review page for this browser; null in Edge until its listing ID is set. */
  private reviewUrl(): string | null {
    return storeUrl(this.window.navigator, chrome.runtime.id);
  }

  private async countSuccessfulSession(): Promise<void> {
    try {
      const local = await getLocalSettings();
      const next = { successfulSessions: local.successfulSessions + 1, ratingPromptDone: local.ratingPromptDone };
      if (shouldShowRatingPrompt({ ...next, canRate: this.reviewUrl() !== null })) {
        next.ratingPromptDone = true;
        this.ratingPrompt = true;
      }
      await this.saveLocal(next);
      if (this.ratingPrompt) this.render();
    } catch {
      // Storage being unavailable must never affect reading.
    }
  }

  private handlePosition(message: PositionMessage): void {
    if (this.state === 'playing') this.trackListening(true, false);
    if (this.finished || this.stopped) return;
    const sentence = this.sentenceById(message.sentenceId);
    if (sentence === undefined) return;

    const changed = message.sentenceId !== this.activeSentenceId;
    this.activeSentenceId = message.sentenceId;

    const result = this.highlighter?.setPosition({
      sentenceId: message.sentenceId,
      charStart: message.charStart,
      charEnd: message.charEnd,
      estimated: message.estimated,
    });

    if (result !== undefined && result.status === 'skipped') {
      this.skipSentence(message.sentenceId);
      this.activeSentenceId = null;
      return;
    }

    // Exactly one layout read per sentence change, reused by auto-scroll.
    const rect = changed && result?.status === 'ok' ? readingRect(result.range, this.window.innerHeight) : null;
    this.autoScroll?.update(rect, message.sentenceId, sentence.blockStart);

    if (this.pendingSelectionClear === message.sentenceId) {
      this.pendingSelectionClear = null;
      this.clearSelection();
    }
  }

  private handleDownloadProgress(message: DownloadProgressMessage): void {
    this.download = {
      loaded: message.loaded,
      total: message.total,
      ...(message.bytesPerSecond === undefined ? {} : { bytesPerSecond: message.bytesPerSecond }),
      ...(message.backup === true ? { backup: true } : {}),
    };
    if (message.total > 0) this.downloadSizeBytes = message.total;
    this.render();
  }

  private handleNotice(message: NoticeMessage): void {
    // The consent and progress areas already render these states; an explicit message (declined
    // download) still goes through the notice area.
    if (
      (message.kind === 'downloadConsent' || message.kind === 'downloadStarted') &&
      (message.message === undefined || message.message === '')
    ) {
      return;
    }
    const text = noticeText(message.kind, message.message);
    if (text === null) return;
    if (ONCE_NOTICES.has(message.kind)) {
      if (this.noticeSeen.has(message.kind)) return;
      this.noticeSeen.add(message.kind);
    }
    this.notice = text;
    // `render` announces the new notice through the player's aria-live region.
    this.render();
  }

  // --- commands / player actions -------------------------------------------------------------

  private handlePlayerAction(action: PlayerAction): void {
    switch (action.type) {
      case 'togglePlay':
        this.toggle();
        break;
      case 'play':
        // A stopped session has no controller scope left (PB-6 replaced tab); Play starts over.
        if (this.stopped) {
          this.finished = false;
          this.restart();
          break;
        }
        this.send({ type: 'play' });
        break;
      case 'pause':
        this.send({ type: 'pause' });
        break;
      case 'resume':
        this.send({ type: 'resume' });
        break;
      case 'previous':
        this.send({ type: 'prevBlock' });
        break;
      case 'next':
        this.send({ type: 'nextBlock' });
        break;
      case 'stop':
        this.teardown({ notify: true });
        break;
      case 'retry':
        this.send({ type: 'play' });
        this.player?.announce('Trying again');
        break;
      case 'report':
        // A prefilled GitHub issue: extension and browser version only, never the page.
        this.window.open(
          issueUrl({ version: this.extensionVersion(), browser: browserVersion(this.window.navigator), backend: 'wasm' }),
          '_blank',
          'noopener',
        );
        break;
      case 'readAgain':
        this.finished = false;
        this.send({ type: 'play' });
        this.render();
        break;
      case 'readWholePage':
        this.readWholePage();
        break;
      case 'selectText':
        this.awaitSelection();
        break;
      case 'backToReading':
        this.followReading();
        break;
      case 'consent':
        this.consent = false;
        this.consentAnswered = true;
        this.send({ type: 'consentDownload' });
        this.render();
        break;
      case 'decline':
        this.consent = false;
        this.consentAnswered = true;
        this.send({ type: 'declineDownload' });
        this.render();
        break;
      case 'cancelDownload':
        this.download = null;
        this.send({ type: 'cancelDownload' });
        this.render();
        break;
      case 'openSettings':
        // Content scripts cannot open the options page themselves; the service worker can.
        void chrome.runtime.sendMessage({ channel: OPEN_OPTIONS_CHANNEL }).catch(() => {});
        break;
      case 'rate': {
        this.ratingPrompt = false;
        const url = this.reviewUrl();
        if (url !== null) this.window.open(url, '_blank', 'noopener');
        this.render();
        break;
      }
      case 'dismissRating':
        this.ratingPrompt = false;
        this.render();
        break;
      case 'setSpeed':
        this.updateSpeed(action.speed);
        break;
      case 'setVoice':
        this.updateVoice(action.voice);
        break;
      case 'setLangOverride':
        this.updateLangOverride(action.langOverride);
        break;
      case 'dragEnd':
        this.settings.local = { ...this.settings.local, playerPosition: action.position };
        this.persistLocal({ playerPosition: action.position });
        break;
      case 'minimize':
        this.setPlayerMinimized(true);
        break;
      case 'expand':
        this.setPlayerMinimized(false);
        break;
      case 'bubbleDragEnd':
        this.settings.local = { ...this.settings.local, bubblePosition: action.position };
        this.persistLocal({ bubblePosition: action.position });
        break;
    }
  }

  /** Minimize/expand is sticky: the next session on any page opens the same way. */
  private setPlayerMinimized(minimized: boolean): void {
    if (this.settings.local.playerMinimized === minimized) return;
    this.settings.local = { ...this.settings.local, playerMinimized: minimized };
    this.persistLocal({ playerMinimized: minimized });
    this.render();
  }

  // --- external settings -----------------------------------------------------------------------

  /**
   * Applies settings written by the options page or another tab. The in-memory copy is updated
   * first (so the session's own write cannot echo back into a command), then playback commands are
   * sent only for values that actually changed (VC-3, SP-2, LG-3).
   */
  private applyExternalSettings(next: SyncSettings): void {
    const previous = this.settings.sync;
    this.settings.sync = { ...next, voiceByLang: { ...next.voiceByLang } };
    if (next.autoScroll !== previous.autoScroll) this.autoScroll?.setEnabled(next.autoScroll);
    if (next.highlight !== previous.highlight) this.highlighter?.setStyle(next.highlight);
    if (next.highlightColor !== previous.highlightColor) this.highlighter?.setColor(next.highlightColor);
    if (!this.active || !this.sessionStarted) {
      this.render();
      return;
    }
    if (clampSpeed(next.speed) !== clampSpeed(previous.speed)) {
      this.send({ type: 'setSpeed', speed: clampSpeed(next.speed) });
    }
    if (next.langOverride !== previous.langOverride) {
      this.send({ type: 'setLangOverride', langOverride: next.langOverride });
    }
    const lang = this.activeLang();
    if (next.voiceByLang[lang] !== previous.voiceByLang[lang]) {
      this.send({ type: 'setVoice', voice: next.voiceByLang[lang] });
    }
    this.render();
  }

  // --- test observability (fake build) and public command wrappers ------------------------------

  /** Read-only view of the session for the fake-build e2e hook. */
  snapshot(): SessionSnapshot {
    const activeSentence = this.activeSentenceId === null ? undefined : this.sentenceById(this.activeSentenceId);
    return {
      active: this.active,
      state: this.state,
      sessionId: this.sessionId,
      generationId: this.generationId,
      sentenceId: this.activeSentenceId,
      sentenceIndex:
        activeSentence === undefined || this.extraction === null
          ? -1
          : this.extraction.sentences.indexOf(activeSentence),
      finished: this.finished,
      stopped: this.stopped,
      noContent: this.noContent,
      consent: this.consent,
      error: this.error,
      notice: this.notice,
      autoScrollPaused: this.autoScrollPaused,
      playerVisible: this.player?.hostElement.isConnected === true,
      statusText: this.player?.statusText ?? '',
      sentences:
        this.extraction?.sentences.map((sentence) => ({
          id: sentence.id,
          blockId: sentence.blockId,
          text: sentence.text,
        })) ?? [],
    };
  }

  // Public command wrappers used by the player, shortcuts and the fake-build e2e hook.
  followReading(): void {
    this.autoScroll?.resumeTo(this.currentSentenceRect());
  }

  nextBlock(): void {
    if (this.active) this.send({ type: 'nextBlock' });
  }

  previousBlock(): void {
    if (this.active) this.send({ type: 'prevBlock' });
  }

  pauseReading(): void {
    if (this.active) this.send({ type: 'pause' });
  }

  resumeReading(): void {
    if (this.active) this.send({ type: 'resume' });
  }

  stopReading(): void {
    this.teardown({ notify: true });
  }

  /**
   * Test-hook builds only: the player's Download button (the consent UI lives in a closed shadow
   * root that automation cannot click). Same action the button dispatches.
   */
  consentToDownload(): void {
    if (this.active) this.handlePlayerAction({ type: 'consent' });
  }

  /** The player's Cancel during the model download (test hook and keyboard path). */
  cancelDownload(): void {
    if (this.active) this.handlePlayerAction({ type: 'cancelDownload' });
  }

  private updateSpeed(speed: number): void {
    const next = clampSpeed(speed);
    if (next === this.settings.sync.speed) return;
    this.settings.sync = { ...this.settings.sync, speed: next };
    this.persistSync({ speed: next });
    this.send({ type: 'setSpeed', speed: next });
    this.render();
    this.player?.announce(`Speed ${formatSpeed(next)}`);
  }

  private updateVoice(voice: string): void {
    const lang = this.activeLang();
    const resolved = normalizeVoiceForLang(voice, lang);
    if (this.settings.sync.voiceByLang[lang] === resolved) return;
    const voiceByLang = { ...this.settings.sync.voiceByLang, [lang]: resolved };
    this.settings.sync = { ...this.settings.sync, voiceByLang };
    this.persistSync({ voiceByLang });
    this.send({ type: 'setVoice', voice: resolved });
    const label = getVoice(resolved)?.label ?? resolved;
    // `flashNotice` renders, and the player announces the new notice through its live region.
    this.flashNotice(`Voice changed to ${label}`);
  }

  /**
   * Shows a transient notice (voice changes) without disturbing controller notices: it clears
   * itself only if no other notice replaced it in the meantime.
   */
  private flashNotice(text: string): void {
    this.notice = text;
    this.render();
    this.clearNoticeTimer();
    this.noticeTimer = setTimeout(() => {
      this.noticeTimer = null;
      if (this.notice !== text) return;
      this.notice = null;
      this.render();
    }, 4000);
  }

  private clearNoticeTimer(): void {
    if (this.noticeTimer !== null) {
      clearTimeout(this.noticeTimer);
      this.noticeTimer = null;
    }
  }

  private updateLangOverride(langOverride: LangOverride): void {
    if (this.settings.sync.langOverride === langOverride) return;
    this.settings.sync = { ...this.settings.sync, langOverride };
    this.persistSync({ langOverride });
    this.send({ type: 'setLangOverride', langOverride });
    this.render();
    const label =
      langOverride === 'auto' ? 'Language detected automatically' : `Reading in ${langOverride === 'es' ? 'Spanish' : 'English'}`;
    this.player?.announce(label);
  }

  private send(payload: CommandPayload): void {
    this.transport.post({
      ...payload,
      sessionId: this.sessionId,
      generationId: this.generationId,
    } as ContentCommand);
  }

  // --- session lifecycle ---------------------------------------------------------------------

  /**
   * The PDF reader page holds nothing but the document's text, so it asks for the whole page
   * (Readability would drop short paragraphs and headings). Only this extension's own reader page
   * can ask: a web page setting the same attribute is ignored.
   */
  private preferredMode(): 'main' | 'wholePage' {
    const root = this.document.documentElement;
    if (root?.dataset['readSparrowExtract'] !== 'whole-page') return 'main';
    return this.isReaderPage() ? 'wholePage' : 'main';
  }

  private isReaderPage(): boolean {
    try {
      return isReaderUrl(this.window.location.href, chrome.runtime.getURL(READER_PAGE));
    } catch {
      return false;
    }
  }

  /**
   * The reader page's sticky toolbar (`data-read-sparrow-top-bar`, honoured on the reader page
   * only): the player starts below it, and auto-scroll keeps the sentence below both.
   */
  private topInset(): number {
    if (!this.isReaderPage()) return 0;
    const bar = this.document.querySelector('[data-read-sparrow-top-bar]');
    return bar === null ? 0 : Math.max(0, Math.round(bar.getBoundingClientRect().bottom));
  }

  /** What covers the top of the viewport: the page's bar (reader) and the player under it. */
  private coveredTop(): number {
    return this.topInset() + (this.player?.height() ?? 0);
  }

  private prepare(from: StartPoint | null): {
    extraction: Extraction;
    startSentence: number;
    startChar: number;
  } {
    const mode = this.preferredMode();
    const extraction = extract(this.document, { mode });
    if (from === null) return { extraction, startSentence: 0, startChar: 0 };
    if (from.kind === 'viewport') return this.onScreen(extraction, mode);

    const at = startAt(extraction, from);
    if (at !== null) return { extraction, ...at };

    // PB-1/US-2: the start can sit in text the article extractor dropped (a section the
    // readability heuristics pruned, a sidebar-like block it did not pick). Reading the
    // selection alone would stop at its end; read the whole page from there instead so
    // playback continues past it.
    if (mode !== 'wholePage') {
      const wholePage = extract(this.document, { mode: 'wholePage' });
      const wholeAt = startAt(wholePage, from);
      if (wholeAt !== null) return { extraction: wholePage, ...wholeAt };
    }

    if (from.kind === 'selection') {
      // Neither extraction contains the selection start: fall back to the selected text (EX-5).
      const selected = extract(this.document, { mode: 'selection', selection: from.range });
      if (selected.sentences.length > 0) {
        return { extraction: selected, startSentence: 0, startChar: 0 };
      }
      return { extraction, startSentence: 0, startChar: 0 };
    }
    // A right-clicked spot outside anything readable: start with what is on screen.
    return this.onScreen(extraction, mode);
  }

  /**
   * The first sentence on screen; when the article is entirely above the screen (scrolled past it,
   * into the comments for example), the whole page's; else the top.
   */
  private onScreen(extraction: Extraction, mode: 'main' | 'wholePage'): {
    extraction: Extraction;
    startSentence: number;
    startChar: number;
  } {
    const screen = onScreenStart(extraction);
    if (screen !== null) return { extraction, ...screen };
    if (mode !== 'wholePage') {
      const wholePage = extract(this.document, { mode: 'wholePage' });
      const wholeScreen = onScreenStart(wholePage);
      if (wholeScreen !== null) return { extraction: wholePage, ...wholeScreen };
    }
    return { extraction, ...TOP };
  }

  /**
   * "Read from here": a seek when the position is inside the running session, otherwise a new
   * session from there (also after the end, an error, or while the download is still unanswered).
   */
  readFrom(from: StartPoint): void {
    if (!this.active) return;
    const extraction = this.extraction;
    if (extraction !== null && this.sessionStarted && !this.noContent && SEEKABLE_STATES.has(this.state)) {
      const at = from.kind === 'viewport' ? onScreenStart(extraction) : startAt(extraction, from);
      const sentence = at === null ? undefined : extraction.sentences[at.startSentence];
      if (at !== null && sentence !== undefined) {
        const word = wordBoundsAt(sentence.text, at.startChar);
        const range = extraction.segmentMap.rangeFor(sentence.id, word?.start ?? at.startChar, word?.end);
        this.handleSeek(sentence.id, at.startChar, range);
        return;
      }
    }
    const prepared = this.prepare(from);
    if (prepared.extraction.sentences.length === 0) {
      this.showNoContent();
      return;
    }
    this.beginSession(prepared.extraction, prepared.startSentence, prepared.startChar);
  }

  private beginSession(extraction: Extraction, startSentence: number, startChar: number): void {
    this.stopIdleTimer();
    this.cancelSelectionWait();
    this.clearNoticeTimer();
    this.highlighter?.destroy();

    this.extraction = extraction;
    this.sentencesById = new Map(
      extraction.sentences.map((sentence) => [sentence.id, sentence]),
    );
    const unsupportedBlocks = new Set(
      extraction.blocks.filter((block) => block.langUnsupported).map((block) => block.id),
    );
    this.sessionId = createSessionId();
    this.generationId = 0;
    this.sessionStarted = true;
    this.state = 'idle';
    this.hadState = false;
    this.finished = false;
    this.stopped = false;
    this.noContent = false;
    this.consent = false;
    this.consentAnswered = false;
    this.download = null;
    this.downloadSizeBytes = undefined;
    this.error = null;
    this.notice = null;
    this.noticeSeen.clear();
    this.activeSentenceId = null;
    this.pendingSelectionClear = null;
    this.skippedSentences.clear();
    this.autoScrollPaused = false;
    this.autoScroll?.setEnabled(this.settings.sync.autoScroll);
    this.autoScroll?.reset();

    this.highlighter = new Highlighter({
      document: this.document,
      segmentMap: extraction.segmentMap,
      root: extraction.root,
      onSkip: (sentenceId) => this.skipSentence(sentenceId),
      prefersDark: () => this.prefersDark(),
      style: this.settings.sync.highlight,
      color: this.settings.sync.highlightColor,
      ...(this.highlightApi === undefined ? {} : { highlightApi: this.highlightApi }),
    });
    this.highlighter.start();
    this.seek.attach();

    const sentences: SessionSentence[] = extraction.sentences.map((sentence) => ({
      id: sentence.id,
      blockId: sentence.blockId,
      text: sentence.text,
      lang: sentence.lang,
      kind: sentence.kind,
      blockStart: sentence.blockStart,
      ...(unsupportedBlocks.has(sentence.blockId) ? { langUnsupported: true } : {}),
    }));

    const start = Math.min(Math.max(0, startSentence), Math.max(0, sentences.length - 1));
    this.render();
    this.send({ type: 'startSession', sentences, startSentence: start, startChar: Math.max(0, startChar) });
    this.player?.announce('Starting reading');
  }

  private showNoContent(): void {
    this.noContent = true;
    this.stopped = false;
    this.finished = false;
    this.notice = null;
    this.clearNoticeTimer();
    this.consent = false;
    this.download = null;
    this.error = null;
    this.autoScrollPaused = false;
    this.autoScroll?.setEnabled(false);
    this.highlighter?.destroy();
    this.highlighter = null;
    this.seek.detach();
    this.render();
    this.player?.announce('No readable text found on this page');
  }

  private restart(): void {
    const prepared = this.prepare(selectionStart(this.document));
    if (prepared.extraction.sentences.length === 0) {
      this.showNoContent();
      return;
    }
    this.beginSession(prepared.extraction, prepared.startSentence, prepared.startChar);
  }

  /** The player's "Read whole page" action (EX-5 fallback when no article was found). */
  readWholePage(): void {
    const extraction = extract(this.document, { mode: 'wholePage' });
    if (extraction.sentences.length === 0) {
      this.showNoContent();
      return;
    }
    this.beginSession(extraction, 0, 0);
  }

  private awaitSelection(): void {
    if (this.awaitingSelection) return;
    this.awaitingSelection = true;
    this.notice = 'Select text on the page to read it.';
    this.render();
    if (this.selectionListener !== null) return;
    this.selectionListener = () => this.handleSelectionReady();
    this.document.addEventListener('mouseup', this.selectionListener, true);
  }

  private handleSelectionReady(): void {
    const selection = selectionRange(this.document);
    if (selection === null) return;
    this.cancelSelectionWait();
    const extraction = extract(this.document, { mode: 'selection', selection });
    if (extraction.sentences.length === 0) {
      this.notice = 'No readable text in that selection.';
      this.render();
      return;
    }
    this.beginSession(extraction, 0, 0);
  }

  private cancelSelectionWait(): void {
    this.awaitingSelection = false;
    if (this.selectionListener !== null) {
      this.document.removeEventListener('mouseup', this.selectionListener, true);
      this.selectionListener = null;
    }
  }

  private skipSentence(sentenceId: string): void {
    if (this.skippedSentences.has(sentenceId)) return;
    this.skippedSentences.add(sentenceId);
    this.highlighter?.clear();
    this.send({ type: 'skipSentence', sentenceId });
  }

  private handleSeek(sentenceId: string, charOffset: number, range: Range | null): void {
    // SK-3: clear the previous highlight immediately and show the clicked word optimistically.
    if (range !== null) this.highlighter?.showOptimistic(range);
    this.activeSentenceId = sentenceId;
    this.send({ type: 'seek', sentenceId, charOffset });
    // The browser's own selection is cleared once the controller confirms the new position.
    if (this.document.getSelection()?.isCollapsed === false) this.pendingSelectionClear = sentenceId;
    this.autoScroll?.reset();
  }

  private clearSelection(): void {
    try {
      this.document.getSelection()?.removeAllRanges();
    } catch {
      // A page may hold a selection we cannot touch; never let that break playback.
    }
  }

  private currentSentenceRect(): { top: number; bottom: number } | null {
    if (this.extraction === null || this.activeSentenceId === null) return null;
    const range = this.extraction.segmentMap.rangeFor(this.activeSentenceId);
    if (range === null) return null;
    const rect = range.getBoundingClientRect();
    return inTopViewport({ top: rect.top, bottom: rect.bottom }, range.startContainer.ownerDocument);
  }

  private sentenceById(sentenceId: string): Sentence | undefined {
    return this.sentencesById.get(sentenceId);
  }

  // --- rendering -----------------------------------------------------------------------------

  private activeLang(): Lang {
    const override = this.settings.sync.langOverride;
    if (override !== 'auto') return override;
    const active = this.activeSentenceId === null ? undefined : this.sentenceById(this.activeSentenceId);
    return active?.lang ?? this.extraction?.lang ?? 'en';
  }

  private render(): void {
    const player = this.player;
    if (player === null) return;
    const view = buildPlayerView({
      state: this.state,
      showConsent: this.consent,
      downloadSizeBytes: this.downloadSizeBytes,
      download: this.download,
      notice: this.notice,
      error: this.error,
      finished: this.finished,
      stopped: this.stopped,
      noContent: this.noContent,
      lang: this.activeLang(),
      langOverride: this.settings.sync.langOverride,
      voiceByLang: this.settings.sync.voiceByLang,
      speed: this.settings.sync.speed,
      autoScrollPaused: this.autoScrollPaused,
      theme: this.theme,
      minimized: this.settings.local.playerMinimized,
      ratingPrompt: this.ratingPrompt,
    });
    player.render(view);
    this.playerBottom = this.coveredTop();
  }

  private sampleTheme(): PlayerTheme {
    const prefersDark = this.prefersDark();
    const width = this.window.innerWidth;
    let element: Element | null = elementAt(this.document, Math.round(width / 2), 40);
    if (element !== null && this.player?.isInside(element) === true) {
      element = elementAt(this.document, Math.round(width / 2), this.playerBottom + 32);
    }
    const background = backgroundColorBehind(
      element ?? this.document.body,
      this.document,
      prefersDark ? DARK_BACKGROUND : LIGHT_BACKGROUND,
    );
    return schemeForBackground(background, prefersDark);
  }

  private prefersDark(): boolean {
    try {
      return this.window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
    } catch {
      return false;
    }
  }

  private prefersReducedMotion(): boolean {
    try {
      return this.window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    } catch {
      return false;
    }
  }

  private persistSync(patch: Partial<SyncSettings>): void {
    try {
      const result = this.saveSync(patch);
      if (result !== null && typeof result === 'object' && 'catch' in result) {
        (result as Promise<unknown>).catch(() => {});
      }
    } catch {
      // Storage failures must never break reading; the in-memory settings stay usable.
    }
  }

  private persistLocal(patch: Partial<LocalSettings>): void {
    try {
      const result = this.saveLocal(patch);
      if (result !== null && typeof result === 'object' && 'catch' in result) {
        (result as Promise<unknown>).catch(() => {});
      }
    } catch {
      // Same as above.
    }
  }

  // --- timers / lifecycle watchers -----------------------------------------------------------

  private startIdleTimer(): void {
    this.stopIdleTimer();
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.active && this.state === 'paused') this.teardown({ notify: true });
    }, IDLE_STOP_MS);
  }

  private stopIdleTimer(): void {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private watchUrl(): void {
    this.urlAtStart = this.getUrl();
    this.urlTimer = setInterval(this.checkUrl, URL_POLL_MS);
    this.window.addEventListener('popstate', this.checkUrl);
    this.navigation = (this.window as Window & { navigation?: EventTarget }).navigation ?? null;
    this.navigation?.addEventListener('navigate', this.checkUrl);
  }

  private stopUrlWatch(): void {
    if (this.urlTimer !== null) {
      clearInterval(this.urlTimer);
      this.urlTimer = null;
    }
    this.window.removeEventListener('popstate', this.checkUrl);
    this.navigation?.removeEventListener('navigate', this.checkUrl);
    this.navigation = null;
  }

  private readonly checkUrl = (): void => {
    if (!this.active) return;
    const url = this.getUrl();
    if (url === this.urlAtStart) return;
    // SPA navigation replaced the page under the session: stop everything (PB-3, ER-7).
    this.urlAtStart = url;
    this.teardown({ notify: true });
  };

  private readonly handleResize = (): void => {
    this.playerBottom = this.coveredTop();
    const theme = this.sampleTheme();
    if (theme !== this.theme) {
      this.theme = theme;
      this.render();
    }
  };

  private readonly handlePageHide = (): void => {
    this.teardown({ notify: true });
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
