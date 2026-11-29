import { describe, expect, it } from 'vitest';
import type { DownloadProgress } from '../src/engine/download';
import { createPackDownloads, type PackDownloadRunner } from '../src/engine/pack-download';

interface Controlled {
  runner: PackDownloadRunner;
  runs: { signal: AbortSignal; progress: (progress: DownloadProgress) => void; finish: () => void; fail: (error: unknown) => void }[];
  /** Highest number of runner invocations alive at the same time. */
  peak: () => number;
}

/** A runner whose downloads finish only when the test says so (or when aborted). */
function controlledRunner(): Controlled {
  const runs: Controlled['runs'] = [];
  let alive = 0;
  let peak = 0;
  const runner: PackDownloadRunner = (signal, onProgress) =>
    new Promise<void>((resolve, reject) => {
      alive += 1;
      peak = Math.max(peak, alive);
      const settle = (): void => {
        alive -= 1;
      };
      runs.push({
        signal,
        progress: onProgress,
        finish: () => {
          settle();
          resolve();
        },
        fail: (error) => {
          settle();
          reject(error);
        },
      });
      // Like the real downloader: an abort ends the run, after a last asynchronous write.
      signal.addEventListener('abort', () => {
        setTimeout(() => {
          settle();
          reject(signal.reason);
        }, 5);
      });
    });
  return { runner, runs, peak: () => peak };
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('createPackDownloads', () => {
  it('a second caller joins the download in flight instead of starting another', async () => {
    const control = controlledRunner();
    const downloads = createPackDownloads(control.runner);
    const seenA: number[] = [];
    const seenB: number[] = [];
    const a = downloads.run(undefined, (progress) => seenA.push(progress.loaded));
    await tick();
    control.runs[0]?.progress({ loaded: 10, total: 100 });
    const b = downloads.run(undefined, (progress) => seenB.push(progress.loaded));
    control.runs[0]?.progress({ loaded: 20, total: 100 });
    control.runs[0]?.finish();
    await Promise.all([a, b]);
    expect(control.runs).toHaveLength(1);
    expect(seenA).toEqual([10, 20]);
    // The late joiner gets the last known progress at once, then the rest.
    expect(seenB).toEqual([10, 20]);
  });

  it('one caller cancelling leaves the download running for the other', async () => {
    const control = controlledRunner();
    const downloads = createPackDownloads(control.runner);
    const cancel = new AbortController();
    const leaving = downloads.run(cancel.signal, () => {});
    const staying = downloads.run(undefined, () => {});
    await tick();
    cancel.abort();
    await expect(leaving).rejects.toBeDefined();
    expect(control.runs[0]?.signal.aborted).toBe(false);
    control.runs[0]?.finish();
    await expect(staying).resolves.toBeUndefined();
  });

  it('the download is aborted when its last caller cancels', async () => {
    const control = controlledRunner();
    const downloads = createPackDownloads(control.runner);
    const cancel = new AbortController();
    const only = downloads.run(cancel.signal, () => {});
    await tick();
    cancel.abort();
    await expect(only).rejects.toBeDefined();
    expect(control.runs[0]?.signal.aborted).toBe(true);
  });

  it('a new download starts only after an aborted one has finished writing (never two at once)', async () => {
    const control = controlledRunner();
    const downloads = createPackDownloads(control.runner);
    const cancel = new AbortController();
    const first = downloads.run(cancel.signal, () => {});
    await tick();
    cancel.abort();
    await expect(first).rejects.toBeDefined();
    // Asked again right away (a quick Try again), while the aborted run is still settling.
    const second = downloads.run(undefined, () => {});
    await tick();
    expect(control.runs).toHaveLength(1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(control.runs).toHaveLength(2);
    control.runs[1]?.finish();
    await second;
    expect(control.peak()).toBe(1);
  });

  it('an error reaches every caller, and the next request starts a fresh download', async () => {
    const control = controlledRunner();
    const downloads = createPackDownloads(control.runner);
    const a = downloads.run(undefined, () => {});
    const b = downloads.run(undefined, () => {});
    await tick();
    control.runs[0]?.fail(new Error('unavailable'));
    await expect(a).rejects.toThrow('unavailable');
    await expect(b).rejects.toThrow('unavailable');
    const retry = downloads.run(undefined, () => {});
    await tick();
    expect(control.runs).toHaveLength(2);
    control.runs[1]?.finish();
    await expect(retry).resolves.toBeUndefined();
  });

  it('stop() aborts the download and resolves only once it has settled', async () => {
    const control = controlledRunner();
    const downloads = createPackDownloads(control.runner);
    const running = downloads.run(undefined, () => {});
    await tick();
    let stopped = false;
    const stop = downloads.stop().then(() => {
      stopped = true;
    });
    await tick();
    expect(control.runs[0]?.signal.aborted).toBe(true);
    expect(stopped).toBe(false);
    await stop;
    expect(stopped).toBe(true);
    await expect(running).rejects.toBeDefined();
  });

  it('a download requested while the pack is being deleted starts only after the delete', async () => {
    const control = controlledRunner();
    const downloads = createPackDownloads(control.runner);
    const order: string[] = [];
    let finishDelete = (): void => {};
    const deleting = downloads.exclusive(
      () =>
        new Promise<void>((resolve) => {
          order.push('delete started');
          finishDelete = () => {
            order.push('delete done');
            resolve();
          };
        }),
    );
    await tick();
    const downloading = downloads.run(undefined, () => {});
    await tick();
    expect(control.runs).toHaveLength(0);
    finishDelete();
    await deleting;
    await tick();
    expect(control.runs).toHaveLength(1);
    order.push('download started');
    control.runs[0]?.finish();
    await downloading;
    expect(order).toEqual(['delete started', 'delete done', 'download started']);
  });

  it('refuses a caller that is already cancelled', async () => {
    const control = controlledRunner();
    const downloads = createPackDownloads(control.runner);
    const cancel = new AbortController();
    cancel.abort();
    await expect(downloads.run(cancel.signal, () => {})).rejects.toBeDefined();
    await tick();
    expect(control.runs).toHaveLength(0);
  });
});
