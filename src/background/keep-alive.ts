/**
 * Firefox only: keeps the background event page awake while it hosts the playback document.
 *
 * In Firefox the playback document is an iframe inside the background event page (see
 * offscreen.ts). Firefox suspends an event page after `extensions.background.idle.timeout` (30 s by
 * default) without extension API activity from the background page itself; audio playback, a
 * running Worker, open runtime ports and API calls made by the iframe do not count (measured: a
 * 34-second benchmark in the iframe was killed at 30.8 s even with the iframe pinging). A quiet
 * stretch (a long download, slow synthesis on one CPU thread, a pause) would destroy the iframe,
 * the worker and the AudioContext mid-session. A cheap API call from the background page on an
 * interval resets the timer. It runs exactly while the iframe exists, which is the lifetime the
 * Chrome offscreen document has: the controller's idle-unload timer (Settings) removes the iframe,
 * the pings stop, and Firefox may then suspend the background as usual.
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
