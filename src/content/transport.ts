/**
 * Content ↔ service-worker transport.
 *
 * A long-lived port per content script. If the service worker is restarted (MV3 idle) the port
 * dies; a few short reconnect attempts keep the session alive across that. Only when the port is
 * gone for good (extension reloaded, tab gone) do disconnect handlers fire so the session can tear
 * down its UI.
 */

import type { ContentCommand, OffscreenEvent } from '../shared/messages';
import { connectContentPort, type TypedPort } from '../shared/messaging';

export interface ContentTransport {
  post(command: ContentCommand): void;
  onEvent(handler: (event: OffscreenEvent) => void): () => void;
  onDisconnect(handler: () => void): () => void;
  close(): void;
}

export interface ContentTransportOptions {
  connect?: () => TypedPort<ContentCommand, OffscreenEvent> | null;
  retryDelayMs?: number;
  maxRetries?: number;
}

const DEFAULT_RETRY_DELAY_MS = 500;
const DEFAULT_MAX_RETRIES = 4;
const MAX_QUEUED_COMMANDS = 32;

export function createContentTransport(options: ContentTransportOptions = {}): ContentTransport {
  const connect = options.connect ?? connectContentPort;
  const retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;

  const eventHandlers = new Set<(event: OffscreenEvent) => void>();
  const disconnectHandlers = new Set<() => void>();
  const queue: ContentCommand[] = [];

  let port: TypedPort<ContentCommand, OffscreenEvent> | null = null;
  let closed = false;
  let retries = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let offMessage: (() => void) | null = null;
  let offDisconnect: (() => void) | null = null;

  function detachPort(): void {
    offMessage?.();
    offDisconnect?.();
    offMessage = null;
    offDisconnect = null;
    port = null;
  }

  function fail(): void {
    if (closed) return;
    closed = true;
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    detachPort();
    for (const handler of [...disconnectHandlers]) handler();
  }

  function scheduleRetry(): void {
    if (closed || retryTimer !== null) return;
    if (retries >= maxRetries) {
      fail();
      return;
    }
    retries += 1;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      open();
    }, retryDelayMs);
  }

  function open(): void {
    if (closed || port !== null) return;
    const next = connect();
    if (next === null) {
      scheduleRetry();
      return;
    }
    port = next;
    retries = 0;
    offMessage = next.onMessage((event) => {
      for (const handler of [...eventHandlers]) handler(event);
    });
    offDisconnect = next.onDisconnect(() => {
      if (port !== next) return;
      detachPort();
      scheduleRetry();
    });
    for (const command of queue.splice(0)) next.post(command);
  }

  open();

  return {
    post(command: ContentCommand): void {
      if (closed) return;
      if (port !== null) {
        port.post(command);
        return;
      }
      // Keep the most recent commands only; stale playback commands are worthless.
      queue.push(command);
      if (queue.length > MAX_QUEUED_COMMANDS) queue.shift();
      open();
    },
    onEvent(handler: (event: OffscreenEvent) => void): () => void {
      eventHandlers.add(handler);
      return () => eventHandlers.delete(handler);
    },
    onDisconnect(handler: () => void): () => void {
      disconnectHandlers.add(handler);
      return () => disconnectHandlers.delete(handler);
    },
    close(): void {
      if (closed) return;
      closed = true;
      if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      const current = port;
      detachPort();
      current?.disconnect();
      queue.length = 0;
      eventHandlers.clear();
      disconnectHandlers.clear();
    },
  };
}
