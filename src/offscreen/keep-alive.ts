/**
 * Firefox only: keeps the event page that hosts this document awake.
 *
 * In Firefox the playback document is an iframe inside the background event page (see
 * background/offscreen.ts). Firefox suspends an event page after `extensions.background.idle.timeout`
 * (30 s by default) without extension API activity; audio playback, a running Worker and open
 * runtime ports do not count, so a quiet stretch (a long model-file download, slow synthesis on a
 * weak CPU, a pause) would destroy the iframe, the worker and the AudioContext mid-session.
 * Any extension API call handled by the parent process resets that timer, so a cheap call on an
 * interval does. It runs from the moment this document exists until it is closed, which is the
 * same lifetime the Chrome offscreen document has: the controller's idle-unload timer (Settings)
 * closes the document, the pings stop, and Firefox may then suspend the background as usual.
 */

/** Well under the 30-second default idle timeout, with room for a busy main thread. */
export const KEEP_ALIVE_INTERVAL_MS = 20_000;

export interface KeepAliveOptions {
  ping: () => Promise<unknown>;
  intervalMs?: number;
  setInterval?: (handler: () => void, ms: number) => unknown;
  clearInterval?: (handle: unknown) => void;
}

/** Starts pinging immediately; returns a stop function. */
export function startKeepAlive(options: KeepAliveOptions): () => void {
  const set = options.setInterval ?? ((handler, ms) => globalThis.setInterval(handler, ms));
  const clear = options.clearInterval ?? ((handle) => globalThis.clearInterval(handle as ReturnType<typeof setInterval>));
  const tick = (): void => {
    void options.ping().catch(() => {
      // The extension is reloading or the background is going away; nothing to keep alive.
    });
  };
  tick();
  const handle = set(tick, options.intervalMs ?? KEEP_ALIVE_INTERVAL_MS);
  return () => clear(handle);
}
