/**
 * Content script — text extraction, session start and transport.
 *
 * The extractor lives in `src/content/text/` (pure modules). This file owns the long-lived port to
 * the service worker, idempotent injection, selection-aware session start and event logging. The
 * highlighter and player UI build on the extraction's `SegmentMap` in later tasks.
 */

import type { ContentCommand, OffscreenEvent, PlaybackState, SessionSentence } from '../shared/messages';
import { isOffscreenEvent } from '../shared/messages';
import { connectContentPort, type TypedPort } from '../shared/messaging';
import { createSessionId } from '../shared/ids';
import { getSyncSettings, type LangOverride } from '../shared/settings';
import { extract } from './text';

const GLOBAL_KEY = '__kokoroReadAloud';
const RECONNECT_DELAY_MS = 500;
const MAX_RECONNECT_ATTEMPTS = 10;

interface InjectedApi {
  /** Called when the action/shortcut injects the script into an already-initialized tab. */
  handleAction(): void;
}

declare global {
  interface Window {
    __kokoroReadAloud?: InjectedApi;
  }
}

type WithoutScope<T> = T extends unknown ? Omit<T, 'sessionId' | 'generationId'> : never;
type CommandPayload = WithoutScope<ContentCommand>;

let port: TypedPort<ContentCommand, OffscreenEvent> | null = null;
let reconnectAttempts = 0;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let sessionId = createSessionId();
let generationId = 0;
let state: PlaybackState = 'idle';
const pending: ContentCommand[] = [];

/** The current non-collapsed selection, if any. Collapsed carets do not start at a word. */
function currentSelectionRange(): Range | null {
  const selection = document.getSelection();
  if (selection === null || selection.isCollapsed || selection.rangeCount === 0) return null;
  return selection.getRangeAt(0);
}

function buildCommand(payload: CommandPayload): ContentCommand {
  // The payload union is distributed over Omit<..., scope>; spreading restores the scope.
  return { ...payload, sessionId, generationId } as ContentCommand;
}

function connect(): void {
  if (port !== null) return;
  const next = connectContentPort();
  if (next === null) {
    scheduleReconnect();
    return;
  }
  port = next;
  reconnectAttempts = 0;
  next.onMessage(handleEvent);
  next.onDisconnect(() => {
    if (port === next) port = null;
    scheduleReconnect();
  });
  flush();
}

function scheduleReconnect(): void {
  if (reconnectTimer !== null) return;
  if (reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) return;
  reconnectAttempts += 1;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, RECONNECT_DELAY_MS);
}

function flush(): void {
  if (port === null) return;
  for (const command of pending.splice(0)) port.post(command);
}

function send(payload: CommandPayload): void {
  const command = buildCommand(payload);
  if (port !== null) port.post(command);
  else {
    pending.push(command);
    connect();
  }
}

function handleEvent(event: OffscreenEvent): void {
  if (event.sessionId !== sessionId) return;
  if (event.generationId < generationId) return;
  generationId = event.generationId;

  switch (event.type) {
    case 'state':
      state = event.state;
      console.info('[read-aloud] state', event.state, event.error?.message ?? '');
      break;
    case 'position':
      // Placeholder debug log: ids and numbers only, never page text.
      console.debug('[read-aloud] position', {
        sentenceId: event.sentenceId,
        wordIndex: event.wordIndex,
        charStart: event.charStart,
        charEnd: event.charEnd,
        estimated: event.estimated,
        audioTime: Math.round(event.audioTime * 100) / 100,
      });
      break;
    case 'downloadProgress':
      console.debug('[read-aloud] download', event.loaded, '/', event.total, event.file ?? '');
      break;
    case 'notice':
      console.info('[read-aloud] notice', event.kind, event.message ?? '');
      break;
  }
}

async function startSession(): Promise<void> {
  let langOverride: LangOverride = 'auto';
  try {
    langOverride = (await getSyncSettings()).langOverride;
  } catch {
    // Settings are optional; auto-detection still works without storage access.
  }

  let extraction = extract(document, { mode: 'main' });
  const selection = currentSelectionRange();

  // No article (search results, app UI): if the user selected text, read that selection.
  if (extraction.noMainContent && selection !== null) {
    const selected = extract(document, { mode: 'selection', selection });
    if (selected.sentences.length > 0) extraction = selected;
  }

  if (extraction.sentences.length === 0) {
    // The UI task turns this into the EX-5 "Read whole page" / "Select text" prompt.
    console.info(
      '[read-aloud] no readable content found',
      extraction.noMainContent ? '(no main content)' : '',
    );
    return;
  }

  // PB-1: a selection inside the extracted content starts at its first word. A selection outside
  // it switches to selection mode and reads just those blocks.
  let startSentence = 0;
  let startChar = 0;
  if (selection !== null && extraction.mode !== 'selection') {
    const at = extraction.segmentMap.locate(selection.startContainer, selection.startOffset);
    if (at !== null) {
      const index = extraction.sentences.findIndex((sentence) => sentence.id === at.sentenceId);
      if (index >= 0) {
        startSentence = index;
        startChar = at.charOffset;
      }
    } else {
      const selected = extract(document, { mode: 'selection', selection });
      if (selected.sentences.length > 0) {
        extraction = selected;
        startSentence = 0;
        startChar = 0;
      }
    }
  }

  const sentences: SessionSentence[] = extraction.sentences.map((sentence) => ({
    id: sentence.id,
    blockId: sentence.blockId,
    text: sentence.text,
    lang: langOverride === 'auto' ? sentence.lang : langOverride,
    kind: sentence.kind,
    blockStart: sentence.blockStart,
  }));

  console.info(
    '[read-aloud] extracted',
    sentences.length,
    'sentences',
    extraction.lang,
    extraction.language.source,
    extraction.language.unsupported ? 'unsupported' : '',
  );

  sessionId = createSessionId();
  generationId = 0;
  state = 'idle';
  pending.length = 0;
  connect();
  send({ type: 'startSession', sentences, startSentence, startChar });
}

function handleAction(): void {
  if (state === 'playing' || state === 'buffering' || state === 'loadingModel') {
    send({ type: 'pause' });
    return;
  }
  if (state === 'paused') {
    send({ type: 'resume' });
    return;
  }
  void startSession();
}

function install(): void {
  window[GLOBAL_KEY] = { handleAction };
  connect();
  window.addEventListener('pagehide', () => {
    send({ type: 'stop' });
    port?.disconnect();
    port = null;
  });
  // Fallback delivery path for controller events when the per-tab port is gone.
  chrome.runtime.onMessage.addListener((raw: unknown) => {
    if (isOffscreenEvent(raw)) handleEvent(raw);
    return false;
  });
  void startSession();
}

const existing = window[GLOBAL_KEY];
if (existing !== undefined) {
  // Injected twice (action click / shortcut): toggle instead of duplicating listeners.
  existing.handleAction();
} else {
  install();
}
