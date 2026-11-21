/**
 * Thin typed transport helpers shared by the background, content script, offscreen document and
 * worker. The wire format is always a `ContentCommand` / `OffscreenEvent` (or an engine message);
 * these helpers only add the chrome.runtime boilerplate and runtime validation.
 */

import { isContentCommand, isOffscreenEvent, type ContentCommand, type OffscreenEvent } from './messages';

/** Long-lived port opened by every content script instance, named by convention only. */
export const CONTENT_PORT_NAME = 'read-aloud:content';

/** Envelope the service worker uses to hand a command to the offscreen document. */
export const OFFSCREEN_CHANNEL = 'read-aloud:offscreen';

/** Envelope the offscreen document uses to hand an event to the service worker. */
export const CONTENT_CHANNEL = 'read-aloud:content';

export interface OffscreenCommandEnvelope {
  channel: typeof OFFSCREEN_CHANNEL;
  command: ContentCommand;
}

export interface ContentEventEnvelope {
  channel: typeof CONTENT_CHANNEL;
  event: OffscreenEvent;
}

export function isOffscreenCommandEnvelope(value: unknown): value is OffscreenCommandEnvelope {
  if (typeof value !== 'object' || value === null) return false;
  const envelope = value as Record<string, unknown>;
  return envelope.channel === OFFSCREEN_CHANNEL && isContentCommand(envelope.command);
}

export function isContentEventEnvelope(value: unknown): value is ContentEventEnvelope {
  if (typeof value !== 'object' || value === null) return false;
  const envelope = value as Record<string, unknown>;
  return envelope.channel === CONTENT_CHANNEL && isOffscreenEvent(envelope.event);
}

export interface TypedPort<TIn, TOut> {
  post(message: TIn): void;
  onMessage(handler: (message: TOut) => void): () => void;
  onDisconnect(handler: () => void): () => void;
  disconnect(): void;
}

/**
 * Wraps a `chrome.runtime.Port` with directional types and a guard for inbound messages.
 * Unrelated or malformed messages are dropped silently.
 */
export function typedPort<TIn, TOut>(
  port: chrome.runtime.Port,
  inboundGuard: (value: unknown) => value is TOut,
): TypedPort<TIn, TOut> {
  return {
    post(message: TIn): void {
      try {
        port.postMessage(message);
      } catch {
        // The other end went away between the check and the post; the disconnect handler decides.
      }
    },
    onMessage(handler: (message: TOut) => void): () => void {
      const listener = (raw: unknown): void => {
        if (inboundGuard(raw)) handler(raw);
      };
      port.onMessage.addListener(listener);
      return () => port.onMessage.removeListener(listener);
    },
    onDisconnect(handler: () => void): () => void {
      const listener = (): void => handler();
      port.onDisconnect.addListener(listener);
      return () => port.onDisconnect.removeListener(listener);
    },
    disconnect(): void {
      try {
        port.disconnect();
      } catch {
        // Already disconnected.
      }
    },
  };
}

function extensionRuntimeAvailable(): boolean {
  return (
    typeof chrome !== 'undefined' &&
    chrome.runtime !== undefined &&
    typeof chrome.runtime.connect === 'function'
  );
}

/** Opens the per-tab content port. Returns null outside an extension context (unit tests). */
export function connectContentPort(): TypedPort<ContentCommand, OffscreenEvent> | null {
  if (!extensionRuntimeAvailable()) return null;
  try {
    return typedPort<ContentCommand, OffscreenEvent>(
      chrome.runtime.connect({ name: CONTENT_PORT_NAME }),
      isOffscreenEvent,
    );
  } catch {
    return null;
  }
}

/** Promise wrapper around `chrome.runtime.sendMessage` that rejects when there is no receiver. */
export function sendRuntimeMessage(message: unknown): Promise<unknown> {
  return new Promise((resolve, reject) => {
    if (typeof chrome === 'undefined' || chrome.runtime === undefined) {
      reject(new Error('chrome.runtime is not available'));
      return;
    }
    try {
      chrome.runtime.sendMessage(message, (response: unknown) => {
        const error = chrome.runtime.lastError;
        if (error) reject(new Error(error.message ?? 'sendMessage failed'));
        else resolve(response);
      });
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

/** Registers a validated `chrome.runtime.onMessage` handler; returns an unsubscribe function. */
export function onRuntimeMessage<T>(
  guard: (value: unknown) => value is T,
  handler: (message: T, sender: chrome.runtime.MessageSender) => void,
): () => void {
  if (typeof chrome === 'undefined' || chrome.runtime === undefined) return () => {};
  const listener = (raw: unknown, sender: chrome.runtime.MessageSender): void => {
    if (guard(raw)) handler(raw, sender);
  };
  chrome.runtime.onMessage.addListener(listener);
  return () => chrome.runtime.onMessage.removeListener(listener);
}
