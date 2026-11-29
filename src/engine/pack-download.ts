/**
 * One model-pack download at a time in the engine worker.
 *
 * Two requests can want the pack at once: a reading session's `load` (after the player's consent)
 * and the options/onboarding `download`. Both write the same IndexedDB staging keys and Cache API
 * entries, so they must never run side by side. A caller therefore *joins* the download in flight
 * (and gets its progress) instead of starting a second one.
 *
 * Cancellation is per caller: a caller that aborts leaves at once, and the download itself is
 * aborted only when no caller is left. An aborted download may still be finishing its last
 * IndexedDB write when the next request arrives, so a new download always starts after the
 * previous one has settled. Deleting the pack goes through `exclusive()`: it stops the download in
 * flight, waits for it to settle, and a download requested while the delete runs starts only after
 * it, so nothing writes staged chunks or cache entries while (or after) they are deleted.
 */

import type { DownloadProgress } from './download';

export type PackProgressListener = (progress: DownloadProgress) => void;
export type PackDownloadRunner = (signal: AbortSignal, onProgress: PackProgressListener) => Promise<void>;

export interface PackDownloads {
  /** Joins the download in flight or starts one; resolves once the pack is downloaded. */
  run(signal: AbortSignal | undefined, onProgress: PackProgressListener): Promise<void>;
  /** Aborts the download in flight, if any, and resolves once nothing is writing any more. */
  stop(): Promise<void>;
  /** Like `stop()`, then runs `task` with no download running; later downloads wait for it. */
  exclusive<T>(task: () => Promise<T>): Promise<T>;
}

interface Task {
  controller: AbortController;
  listeners: Set<PackProgressListener>;
  last: DownloadProgress | null;
  done: Promise<void>;
}

function abortError(signal: AbortSignal | undefined): unknown {
  return signal?.reason ?? new DOMException('Aborted', 'AbortError');
}

export function createPackDownloads(runner: PackDownloadRunner): PackDownloads {
  let active: Task | null = null;
  /** Settles when the most recent download (aborted or not) has finished all of its work. */
  let settled: Promise<void> = Promise.resolve();

  function start(): Task {
    const controller = new AbortController();
    const task: Task = { controller, listeners: new Set(), last: null, done: Promise.resolve() };
    task.done = settled.then(async () => {
      if (controller.signal.aborted) throw abortError(controller.signal);
      await runner(controller.signal, (progress) => {
        task.last = progress;
        for (const listener of [...task.listeners]) listener(progress);
      });
    });
    settled = task.done.then(
      () => undefined,
      () => undefined,
    );
    void settled.then(() => {
      if (active === task) active = null;
    });
    active = task;
    return task;
  }

  return {
    run(signal, onProgress) {
      if (signal?.aborted === true) return Promise.reject(abortError(signal));
      const task = active !== null && !active.controller.signal.aborted ? active : start();
      task.listeners.add(onProgress);
      if (task.last !== null) onProgress(task.last);
      return new Promise<void>((resolve, reject) => {
        const leave = (): void => {
          task.listeners.delete(onProgress);
          signal?.removeEventListener('abort', onAbort);
        };
        const onAbort = (): void => {
          leave();
          if (task.listeners.size === 0) task.controller.abort(abortError(signal));
          reject(abortError(signal));
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        task.done.then(
          () => {
            leave();
            resolve();
          },
          (error: unknown) => {
            leave();
            reject(error);
          },
        );
      });
    },
    async stop() {
      await this.exclusive(async () => {});
    },
    exclusive<T>(task: () => Promise<T>): Promise<T> {
      active?.controller.abort();
      active = null;
      const result = settled.then(task);
      settled = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    },
  };
}
