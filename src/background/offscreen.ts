/**
 * Service-worker helpers for the single offscreen document.
 *
 * Creation is idempotent: `chrome.runtime.getContexts` (Chrome 116+) reports an existing document
 * instead of us keeping a flag in memory that dies with the service worker.
 */

import type { ContentCommand } from '../shared/messages';
import {
  OFFSCREEN_CHANNEL,
  sendRuntimeMessage,
  type OffscreenCommandEnvelope,
} from '../shared/messaging';

const OFFSCREEN_PATH = 'offscreen.html';
const SEND_ATTEMPTS = 40;
const SEND_RETRY_MS = 50;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function hasOffscreenDocument(): Promise<boolean> {
  const url = chrome.runtime.getURL(OFFSCREEN_PATH);
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
    documentUrls: [url],
  });
  return contexts.length > 0;
}

export async function ensureOffscreenDocument(): Promise<void> {
  if (await hasOffscreenDocument()) return;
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

/** Closes the document after the controller's 5-minute idle timer (frees GPU memory). */
export async function closeOffscreenDocument(): Promise<void> {
  if (!(await hasOffscreenDocument())) return;
  try {
    await chrome.offscreen.closeDocument();
  } catch {
    // Chrome may close it first (or the service worker was restarted mid-close).
  }
}

/**
 * Sends a message to the offscreen document, waiting for its listener to be ready. The document is
 * created on demand; `sendMessage` rejects until its script has registered the listener, which is
 * a real race on the first message after creation.
 */
export async function sendToOffscreen(message: unknown): Promise<unknown> {
  await ensureOffscreenDocument();
  let lastError: unknown = new Error('Offscreen document did not accept the message');
  for (let attempt = 0; attempt < SEND_ATTEMPTS; attempt += 1) {
    try {
      return await sendRuntimeMessage(message);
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
