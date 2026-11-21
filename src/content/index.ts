/**
 * Content-script entry point.
 *
 * Injected by the service worker on every action click / shortcut. The first injection starts
 * reading immediately; later clicks reach this script as an ACTION_CHANNEL `toggle` message, which
 * pauses/resumes/restarts the live session (UI-1). All page work lives in `Session`; this file only
 * loads settings, creates the transport and keeps the singleton installed across SPA navigations.
 */

import type { PositionMessage, StateMessage } from '../shared/messages';
import { isOffscreenEvent } from '../shared/messages';
import {
  ACTION_CHANNEL,
  isActionEnvelope,
  type ActionResponse,
} from '../shared/control';
import { getLocalSettings, getSyncSettings } from '../shared/settings';
import { Session, type SessionSnapshot } from './session';
import { createContentTransport } from './transport';

const GLOBAL_KEY = '__kokoroReadAloud';

interface InjectedApi {
  /** Called when the action/shortcut injects the script into an already-initialized tab. */
  handleAction(): void;
}

/** One recorded controller event, for the fake-build e2e hook (no page text). */
interface RecordedEvent {
  type: 'state' | 'position' | 'notice' | 'downloadProgress';
  sessionId?: string;
  generationId?: number;
  state?: string;
  sentenceId?: string;
  wordIndex?: number | null;
  charStart?: number;
  charEnd?: number;
  estimated?: boolean;
  audioTime?: number;
}

interface ReadAloudTestApi {
  snapshot(): SessionSnapshot | null;
  events(): readonly RecordedEvent[];
  toggle(): void;
  next(): void;
  previous(): void;
  pause(): void;
  resume(): void;
  stop(): void;
}

declare global {
  interface Window {
    __kokoroReadAloud?: InjectedApi;
    /** Fake build only: e2e observability and command helpers. */
    __readAloudTest?: ReadAloudTestApi;
  }
}

let session: Session | null = null;
let starting: Promise<void> | null = null;
const recordedEvents: RecordedEvent[] = [];
const MAX_RECORDED_EVENTS = 600;

function recordEvent(event: unknown): void {
  if (!__FAKE_ENGINE__ || typeof event !== 'object' || event === null) return;
  const message = event as { type?: unknown; sessionId?: string; generationId?: number };
  const scope = { sessionId: message.sessionId, generationId: message.generationId };
  if (message.type === 'state') {
    const state = event as StateMessage;
    recordedEvents.push({ type: 'state', ...scope, state: state.state });
  } else if (message.type === 'position') {
    const position = event as PositionMessage;
    recordedEvents.push({
      type: 'position',
      ...scope,
      sentenceId: position.sentenceId,
      wordIndex: position.wordIndex,
      charStart: position.charStart,
      charEnd: position.charEnd,
      estimated: position.estimated,
      audioTime: position.audioTime,
    });
  } else if (message.type === 'notice') {
    recordedEvents.push({ type: 'notice' });
  } else if (message.type === 'downloadProgress') {
    recordedEvents.push({ type: 'downloadProgress' });
  } else {
    return;
  }
  if (recordedEvents.length > MAX_RECORDED_EVENTS) recordedEvents.shift();
}

async function startSession(): Promise<void> {
  if (starting !== null) return starting;
  starting = (async () => {
    const [sync, local] = await Promise.all([getSyncSettings(), getLocalSettings()]);
    const transport = createContentTransport();
    if (__FAKE_ENGINE__) transport.onEvent(recordEvent);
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
    created.start();
  })().finally(() => {
    starting = null;
  });
  return starting;
}

function handleAction(): void {
  if (session !== null && session.isActive()) {
    session.toggle();
    return;
  }
  void startSession();
}

// Compile-time branch: the real build keeps an empty function (the hook never exists there).
const installTestHook: () => void = __FAKE_ENGINE__
  ? () => {
      window.__readAloudTest = {
        snapshot: () => session?.snapshot() ?? null,
        events: () => recordedEvents,
        toggle: () => handleAction(),
        next: () => session?.nextBlock(),
        previous: () => session?.previousBlock(),
        pause: () => session?.pauseReading(),
        resume: () => session?.resumeReading(),
        stop: () => session?.stopReading(),
      };
    }
  : () => {};

function install(): void {
  window[GLOBAL_KEY] = { handleAction };
  installTestHook();

  chrome.runtime.onMessage.addListener(
    (raw: unknown, _sender: chrome.runtime.MessageSender, sendResponse: (response: unknown) => void) => {
      if (isActionEnvelope(raw)) {
        // UI-1: the service worker found a live content script; toggle instead of injecting.
        handleAction();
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

  void startSession();
}

const existing = window[GLOBAL_KEY];
if (existing !== undefined) {
  // Injected twice (action click / shortcut): toggle instead of duplicating listeners.
  installTestHook();
  existing.handleAction();
} else {
  install();
}
