/**
 * Content-script entry point.
 *
 * Injected by the service worker on every action click / shortcut / "Read from here". The first
 * injection starts reading immediately; later clicks reach this script as an ACTION_CHANNEL
 * message: `toggle` pauses/resumes/restarts the live session (UI-1), `readFromHere` seeks or starts
 * at the right-clicked spot (read-from-here.ts). All page work lives in `Session`; this file only
 * loads settings, creates the transport and keeps the singleton installed across SPA navigations.
 */

import type { PositionMessage, StateMessage } from '../shared/messages';
import { isOffscreenEvent } from '../shared/messages';
import {
  ACTION_CHANNEL,
  isActionEnvelope,
  isTabAction,
  type ActionResponse,
  type ReadFromHereRequest,
  type TabAction,
} from '../shared/control';
import { getLocalSettings, getSyncSettings } from '../shared/settings';
import { Session, selectionRange, type SessionSnapshot } from './session';
import { ContextMenuPoint, firefoxTargetElement, resolveStart, type StartPoint } from './read-from-here';
import { createContentTransport } from './transport';
import { sameOriginFrameDocuments } from './text/embedded';

const GLOBAL_KEY = '__readSparrow';
/**
 * Set by the service worker (scripting.executeScript `func`, this script's isolated world) right
 * before it injects this file for "Read from here"; page scripts cannot see or set it.
 */
const LAUNCH_KEY = '__readSparrowLaunch';

interface InjectedApi {
  /** Called when the action/shortcut/menu injects the script into an already-initialized tab. */
  handleAction(action?: TabAction): void;
  /** Ends the session (the PDF reader calls it before replacing the document it shows). */
  stop(): void;
  /** The PDF reader appended more pages to the document while a session runs. */
  appendElements(elements: readonly Element[]): void;
}

/** One recorded controller event, for the e2e hook (never page text). */
interface RecordedEvent {
  type: 'state' | 'position' | 'notice' | 'downloadProgress';
  /** Absolute sequence number; survives the retention cap, unlike an array index. */
  seq: number;
  /** `Date.now()` when the event reached the page (same clock as the test runner). */
  at: number;
  sessionId?: string;
  generationId?: number;
  state?: string;
  sentenceId?: string;
  wordIndex?: number | null;
  charStart?: number;
  charEnd?: number;
  estimated?: boolean;
  audioTime?: number;
  loaded?: number;
  total?: number;
  file?: string;
}

interface ReadAloudTestApi {
  snapshot(): SessionSnapshot | null;
  events(): readonly RecordedEvent[];
  /** TEST_HOOK builds: one entry per synthesized sentence (device, voice, RTF, timed flag). */
  stats(): readonly RecordedSynthesisStats[];
  toggle(): void;
  next(): void;
  previous(): void;
  pause(): void;
  resume(): void;
  stop(): void;
  /** Accepts the one-time model download (the player's Download button). */
  consent(): void;
  /** Cancels a running model download (the player's Cancel button in the progress row). */
  cancelDownload(): void;
  /** The player's "Read whole page" button on a page with no detected article. */
  readWholePage(): void;
  /** The player's "Follow reading" button (shown while auto-scroll is suspended). */
  followReading(): void;
}

/** Test-only mirror of the offscreen document's debug stats (never contains page text). */
interface RecordedSynthesisStats {
  device?: string;
  dtype?: string;
  lang?: string;
  voice?: string;
  wallSeconds?: number;
  audioSeconds?: number;
  rtf?: number;
  timed?: boolean;
  isolated?: boolean;
}

declare global {
  interface Window {
    __readSparrow?: InjectedApi;
    [LAUNCH_KEY]?: unknown;
    /** Fake build only: e2e observability and command helpers. */
    __readAloudTest?: ReadAloudTestApi;
  }
}

let session: Session | null = null;
let starting: Promise<void> | null = null;
let contextPoint: ContextMenuPoint | null = null;
const recordedEvents: RecordedEvent[] = [];
let recordedSeq = 0;
const recordedStats: RecordedSynthesisStats[] = [];
const MAX_RECORDED_EVENTS = 20_000;
/** TEST_HOOK builds only: channel the offscreen document reports synthesis numbers on. */
const DEBUG_CHANNEL = 'read-aloud:debug';

function recordStats(raw: unknown): void {
  if (!(__FAKE_ENGINE__ || __TEST_HOOK__) || typeof raw !== 'object' || raw === null) return;
  const envelope = raw as { channel?: unknown; stats?: unknown };
  if (envelope.channel !== DEBUG_CHANNEL) return;
  if (typeof envelope.stats !== 'object' || envelope.stats === null) return;
  recordedStats.push(envelope.stats as RecordedSynthesisStats);
  if (recordedStats.length > MAX_RECORDED_EVENTS) recordedStats.shift();
}

function recordEvent(event: unknown): void {
  if (!(__FAKE_ENGINE__ || __TEST_HOOK__) || typeof event !== 'object' || event === null) return;
  const message = event as { type?: unknown; sessionId?: string; generationId?: number };
  const scope = { sessionId: message.sessionId, generationId: message.generationId };
  const seq = (recordedSeq += 1);
  const at = Date.now();
  if (message.type === 'state') {
    const state = event as StateMessage;
    recordedEvents.push({ type: 'state', seq, at, ...scope, state: state.state });
  } else if (message.type === 'position') {
    const position = event as PositionMessage;
    recordedEvents.push({
      type: 'position',
      seq,
      at,
      ...scope,
      sentenceId: position.sentenceId,
      wordIndex: position.wordIndex,
      charStart: position.charStart,
      charEnd: position.charEnd,
      estimated: position.estimated,
      audioTime: position.audioTime,
    });
  } else if (message.type === 'notice') {
    recordedEvents.push({ type: 'notice', seq, at });
  } else if (message.type === 'downloadProgress') {
    const progress = event as { loaded?: number; total?: number; file?: string };
    // The downloader reports every stream read (hundreds per file); keep ~1% steps plus the
    // completion event so the ring buffer is not flooded before playback starts.
    const previous = recordedEvents[recordedEvents.length - 1];
    if (
      previous?.type === 'downloadProgress' &&
      previous.file === progress.file &&
      typeof progress.loaded === 'number' &&
      typeof progress.total === 'number' &&
      progress.loaded < progress.total &&
      progress.loaded - (previous.loaded ?? 0) < progress.total / 100
    ) {
      return;
    }
    recordedEvents.push({
      type: 'downloadProgress',
      seq,
      at,
      ...(typeof progress.loaded === 'number' ? { loaded: progress.loaded } : {}),
      ...(typeof progress.total === 'number' ? { total: progress.total } : {}),
      ...(typeof progress.file === 'string' ? { file: progress.file } : {}),
    });
  } else {
    return;
  }
  if (recordedEvents.length > MAX_RECORDED_EVENTS) recordedEvents.shift();
}

async function startSession(from?: StartPoint): Promise<void> {
  if (starting !== null) {
    // A session is being created right now; move it to the requested spot once it exists.
    if (from !== undefined) void starting.then(() => session?.readFrom(from));
    return starting;
  }
  starting = (async () => {
    const [sync, local] = await Promise.all([getSyncSettings(), getLocalSettings()]);
    const transport = createContentTransport();
    // Compile-time branch: only the fake engine and TEST_HOOK builds record events.
    if (__FAKE_ENGINE__ || __TEST_HOOK__) transport.onEvent(recordEvent);
    const created: Session = new Session({
      document,
      window,
      settings: { sync, local },
      transport,
      onTeardown: () => {
        // A later action click starts a fresh Session against the new page state.
        if (session === created) session = null;
      },
    });
    session = created;
    created.start(from);
  })().finally(() => {
    starting = null;
  });
  return starting;
}

function startPoint(request: ReadFromHereRequest): StartPoint {
  return resolveStart(request, {
    selection: (inFrame) => selectionRange(document, inFrame ? 'frame' : 'page'),
    targetElement: firefoxTargetElement,
    contextPoint: (inFrame) => contextPoint?.take(inFrame) ?? null,
  });
}

function handleAction(action: TabAction = { action: 'toggle' }): void {
  if (action.action === 'readFromHere') {
    // Resolved now, before the player or any await changes the page.
    const from = startPoint(action.request);
    if (session !== null && session.isActive()) session.readFrom(from);
    else void startSession(from);
    return;
  }
  if (session !== null && session.isActive()) {
    session.toggle();
    return;
  }
  void startSession();
}

/** The "Read from here" request the service worker left for this injection, once. */
function takeLaunch(): TabAction | undefined {
  const launch = window[LAUNCH_KEY];
  delete window[LAUNCH_KEY];
  return isTabAction(launch) ? launch : undefined;
}

// Compile-time branch: a normal build keeps an empty function (the hook never exists there).
const installTestHook: () => void = __FAKE_ENGINE__ || __TEST_HOOK__
  ? () => {
      window.__readAloudTest = {
        snapshot: () => session?.snapshot() ?? null,
        events: () => recordedEvents,
        stats: () => recordedStats,
        toggle: () => handleAction(),
        next: () => session?.nextBlock(),
        previous: () => session?.previousBlock(),
        pause: () => session?.pauseReading(),
        resume: () => session?.resumeReading(),
        stop: () => session?.stopReading(),
        consent: () => session?.consentToDownload(),
        cancelDownload: () => session?.cancelDownload(),
        readWholePage: () => session?.readWholePage(),
        followReading: () => session?.followReading(),
      };
    }
  : () => {};

function install(): void {
  window[GLOBAL_KEY] = {
    handleAction,
    stop: () => session?.stopReading(),
    appendElements: (elements) => session?.appendElements(elements),
  };
  // Chrome does not say where the menu was opened; remember the caret of each right-click here.
  contextPoint = new ContextMenuPoint({
    document,
    ignore: () => session?.playerHost ?? null,
    frames: () => sameOriginFrameDocuments(document),
  });
  contextPoint.attach();
  installTestHook();
  if (__FAKE_ENGINE__ || __TEST_HOOK__) {
    chrome.runtime.onMessage.addListener((raw: unknown) => {
      recordStats(raw);
      return false;
    });
  }

  chrome.runtime.onMessage.addListener(
    (raw: unknown, _sender: chrome.runtime.MessageSender, sendResponse: (response: unknown) => void) => {
      if (isActionEnvelope(raw)) {
        // UI-1: the service worker found a live content script; toggle (or read from here)
        // instead of injecting.
        handleAction(raw);
        const response: ActionResponse = { channel: ACTION_CHANNEL, handled: true };
        sendResponse(response);
        return false;
      }
      // Fallback delivery path for controller events when the per-tab port is gone (service-worker
      // restart). The primary path is the transport's port.
      if (session !== null && isOffscreenEvent(raw)) session.handleEvent(raw);
      return false;
    },
  );

  handleAction(takeLaunch());
}

const existing = window[GLOBAL_KEY];
if (existing !== undefined) {
  // Injected twice (action click / shortcut / menu): act instead of duplicating listeners.
  installTestHook();
  existing.handleAction(takeLaunch());
} else {
  install();
}
