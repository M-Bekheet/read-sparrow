/**
 * Background helpers for the single playback document (`offscreen.html`).
 *
 * Chrome: an offscreen document. Creation is idempotent: `chrome.runtime.getContexts` (Chrome
 * 116+) reports an existing document instead of us keeping a flag in memory that dies with the
 * service worker.
 *
 * Firefox has no `chrome.offscreen`, but its Manifest V3 background is an event page with a DOM.
 * The same `offscreen.html` is loaded there in a hidden iframe: it is an extension page with the
 * same APIs and the same `chrome.runtime` messaging, so the controller, the worker and every
 * message path stay identical across browsers. The iframe lives exactly as long as the background
 * page; the background keeps itself awake while the iframe exists (see keep-alive.ts).
 */

import type { ContentCommand } from '../shared/messages';
import { startKeepAlive } from './keep-alive';
import {
  OFFSCREEN_CHANNEL,
  sendRuntimeMessage,
  type OffscreenCommandEnvelope,
} from '../shared/messaging';

const OFFSCREEN_PATH = 'offscreen.html';
const FRAME_ID = 'read-sparrow-playback';

/** Firefox: stops the background keep-alive started with the playback iframe. */
let stopKeepAlive: (() => void) | null = null;
const SEND_ATTEMPTS = 40;
const SEND_RETRY_MS = 50;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function playbackFrame(): HTMLIFrameElement | null {
  return document.getElementById(FRAME_ID) as HTMLIFrameElement | null;
}

// Branches test `__BROWSER__` directly (a literal after the build's define) so each bundle keeps
// only its own browser's code: the Firefox bundle has no chrome.offscreen calls at all.

export async function hasOffscreenDocument(): Promise<boolean> {
  if (__BROWSER__ === 'firefox') {
    return playbackFrame() !== null;
  } else {
    const url = chrome.runtime.getURL(OFFSCREEN_PATH);
    const contexts = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT'],
      documentUrls: [url],
    });
    return contexts.length > 0;
  }
}

export async function ensureOffscreenDocument(): Promise<void> {
  if (await hasOffscreenDocument()) return;
  if (__BROWSER__ === 'firefox') {
    const frame = document.createElement('iframe');
    frame.id = FRAME_ID;
    frame.src = chrome.runtime.getURL(OFFSCREEN_PATH);
    document.body.append(frame);
    stopKeepAlive?.();
    stopKeepAlive = startKeepAlive({ ping: () => chrome.runtime.getPlatformInfo() });
  } else {
    try {
      await chrome.offscreen.createDocument({
        url: OFFSCREEN_PATH,
        reasons: [chrome.offscreen.Reason.WORKERS, chrome.offscreen.Reason.AUDIO_PLAYBACK],
        justification: 'Run the local text-to-speech worker and play synthesized audio.',
      });
    } catch (error) {
      // Racing callers can both try to create it; a second creation is not an error for us.
      if (!/single offscreen/i.test(String(error))) throw error;
    }
  }
}

/** Closes the document after the controller's idle timer (frees the model's memory). */
export async function closeOffscreenDocument(): Promise<void> {
  if (__BROWSER__ === 'firefox') {
    playbackFrame()?.remove();
    stopKeepAlive?.();
    stopKeepAlive = null;
  } else {
    if (!(await hasOffscreenDocument())) return;
    try {
      await chrome.offscreen.closeDocument();
    } catch {
      // Chrome may close it first (or the service worker was restarted mid-close).
    }
  }
}

/**
 * Sends a message to the offscreen document, waiting for its listener to be ready. The document is
 * created on demand, so the first message after creation races its script registering the
 * listener. Until then Chrome rejects `sendMessage`, but Firefox resolves it with `undefined` when
 * some other extension page (an options or onboarding tab listening for download progress) has a
 * listener that doesn't answer. The playback document answers every message it handles, so an
 * `undefined` answer means "not delivered yet" in both browsers and is retried like a rejection.
 */
export async function sendToOffscreen(message: unknown): Promise<unknown> {
  await ensureOffscreenDocument();
  let lastError: unknown = new Error('Offscreen document did not accept the message');
  for (let attempt = 0; attempt < SEND_ATTEMPTS; attempt += 1) {
    try {
      const response = await sendRuntimeMessage(message);
      if (response !== undefined) return response;
      lastError = new Error('The playback document did not answer');
      await delay(SEND_RETRY_MS);
    } catch (error) {
      lastError = error;
      await delay(SEND_RETRY_MS);
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

/** Forwards a playback command to the offscreen document. */
export async function sendCommandToOffscreen(command: ContentCommand): Promise<void> {
  const envelope: OffscreenCommandEnvelope = { channel: OFFSCREEN_CHANNEL, command };
  await sendToOffscreen(envelope);
}
