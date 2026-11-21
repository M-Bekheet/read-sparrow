/**
 * Content script — placeholder extractor and transport (task 1).
 *
 * It grabs the page's paragraphs from `innerText` so the whole pipeline can run end-to-end, opens
 * the long-lived port to the service worker and reports controller events to the console. The real
 * extractor (Readability + DOM Range map), highlighter and player UI replace the marked sections in
 * later tasks; the port/session plumbing and the idempotency guard stay.
 */

import type { ContentCommand, OffscreenEvent, PlaybackState, SessionSentence } from '../shared/messages';
import { isOffscreenEvent } from '../shared/messages';
import { connectContentPort, type TypedPort } from '../shared/messaging';
import { createSessionId } from '../shared/ids';
import { detectLangFromTag, type Lang } from '../shared/languages';
import { getSyncSettings } from '../shared/settings';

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
let sentences: SessionSentence[] = [];
const pending: ContentCommand[] = [];

function documentLang(): Lang {
  return detectLangFromTag(document.documentElement.lang);
}

/** Temporary extractor: paragraphs from the rendered text, one sentence per paragraph. */
function collectSentences(lang: Lang): SessionSentence[] {
  const body = document.body;
  if (body === null) return [];
  const paragraphs = (body.innerText ?? '')
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.replace(/\s+/g, ' ').trim())
    .filter((paragraph) => paragraph.length > 0);

  return paragraphs.map((text, index) => ({
    id: `s${index}`,
    blockId: `b${index}`,
    text,
    lang,
  }));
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
  let lang = documentLang();
  // Reading the override here only decides sentence tags; the controller applies it too.
  try {
    const settings = await getSyncSettings();
    if (settings.langOverride !== 'auto') lang = settings.langOverride;
  } catch {
    // Settings are optional for the placeholder.
  }
  sentences = collectSentences(lang);
  if (sentences.length === 0) {
    console.info('[read-aloud] no readable text found on this page');
    return;
  }
  sessionId = createSessionId();
  generationId = 0;
  state = 'idle';
  pending.length = 0;
  connect();
  send({ type: 'startSession', sentences, startSentence: 0, startChar: 0 });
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
