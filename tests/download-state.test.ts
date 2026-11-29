import { describe, expect, it } from 'vitest';
import {
  INITIAL_DOWNLOAD_STATE,
  describeDownload,
  errorReason,
  downloadingText,
  formatDuration,
  reduceDownload,
  type DownloadEvent,
  type DownloadState,
} from '../src/shared/download-state';

const MB = 1_000_000;

function run(events: DownloadEvent[], from: DownloadState = INITIAL_DOWNLOAD_STATE): DownloadState {
  return events.reduce(reduceDownload, from);
}

describe('download state machine', () => {
  it('absent → checking → downloading → installed', () => {
    const state = run([
      { type: 'inventory', installed: false },
      { type: 'start', variant: 'int8' },
      { type: 'space', neededBytes: 92 * MB, availableBytes: 10_000 * MB },
      { type: 'progress', variant: 'int8', loaded: 46 * MB, total: 92 * MB, bytesPerSecond: 4 * MB },
    ]);
    expect(state).toMatchObject({ kind: 'downloading', loaded: 46 * MB });
    expect(describeDownload(state)).toMatchObject({ fraction: 0.5, secondary: 'cancel' });
    expect(describeDownload(state).text).toBe('Downloading… \u200750% · 46 of 92 MB · \u2007\u20074.0 MB/s · \u20070:12 left');
    expect(reduceDownload(state, { type: 'done' })).toEqual({ kind: 'installed' });
  });

  it('warns about low space and lets the user proceed or cancel', () => {
    const low = run([
      { type: 'start', variant: 'int8' },
      { type: 'space', neededBytes: 326 * MB, availableBytes: 400 * MB },
    ]);
    expect(low.kind).toBe('lowSpace');
    expect(describeDownload(low)).toMatchObject({ primary: 'proceed', secondary: 'cancel', tone: 'warning' });
    expect(reduceDownload(low, { type: 'proceed' })).toMatchObject({ kind: 'downloading', total: 326 * MB });
    expect(reduceDownload(low, { type: 'cancelled' })).toMatchObject({ kind: 'cancelled', loaded: 0 });
  });

  it('treats an unknown estimate as enough space', () => {
    const state = run([
      { type: 'start', variant: 'int8' },
      { type: 'space', neededBytes: 92 * MB, availableBytes: null },
    ]);
    expect(state.kind).toBe('downloading');
  });

  it('cancel mid-download offers Resume with the bytes kept', () => {
    const state = run([
      { type: 'start', variant: 'int8' },
      { type: 'space', neededBytes: 92 * MB, availableBytes: null },
      { type: 'progress', variant: 'int8', loaded: 30 * MB, total: 92 * MB },
      { type: 'cancelled' },
    ]);
    expect(state).toMatchObject({ kind: 'cancelled', loaded: 30 * MB });
    expect(describeDownload(state).primary).toBe('resume');
    // Resume goes through the same space check.
    expect(reduceDownload(state, { type: 'start', variant: 'int8' }).kind).toBe('checking');
  });

  it('maps failures to plain-language errors with Try again', () => {
    const base = run([{ type: 'start', variant: 'int8' }, { type: 'space', neededBytes: 1, availableBytes: null }]);
    const offline = reduceDownload(base, { type: 'failed', code: 'offline', message: 'x' });
    expect(offline).toMatchObject({ kind: 'error', reason: 'offline' });
    expect(describeDownload(offline).text).toContain("You're offline");
    expect(describeDownload(offline).primary).toBe('retry');
    expect(describeDownload(reduceDownload(base, { type: 'failed', code: 'storage-quota', message: 'x' })).text).toContain('disk space');
    expect(describeDownload(reduceDownload(base, { type: 'failed', code: 'boom', message: 'weird' })).text).toContain('weird');
  });

  it('every source failed: one plain message, Try again and Report a problem', () => {
    const base = run([{ type: 'start', variant: 'int8' }, { type: 'space', neededBytes: 1, availableBytes: null }]);
    const failed = describeDownload(reduceDownload(base, { type: 'failed', code: 'download-failed', message: 'voices_en.npz could not be downloaded from any source' }));
    expect(failed.text).toBe("Couldn't download the voice. Check your internet connection, then try again. What was downloaded is kept.");
    expect(failed).toMatchObject({ primary: 'retry', report: true, tone: 'error' });
    // Nothing to report when the disk is full or the computer is offline.
    expect(describeDownload(reduceDownload(base, { type: 'failed', code: 'storage-quota', message: 'x' })).report).toBe(false);
    expect(describeDownload(reduceDownload(base, { type: 'failed', code: 'offline', message: 'x' })).report).toBe(false);
  });

  it('shows the backup source as one calm line, keeping the count', () => {
    const state = run([
      { type: 'start', variant: 'int8' },
      { type: 'space', neededBytes: 92_000_000, availableBytes: null },
      { type: 'progress', variant: 'int8', loaded: 46_000_000, total: 92_000_000, backup: true },
    ]);
    expect(describeDownload(state)).toMatchObject({ fraction: 0.5, secondary: 'cancel', report: false });
    expect(describeDownload(state).text).toBe('Still downloading from a backup source… \u200750% · 46 of 92 MB');
  });

  it('an inventory answer never interrupts a running download', () => {
    const downloading = run([{ type: 'progress', variant: 'int8', loaded: 1, total: 2 }]);
    expect(reduceDownload(downloading, { type: 'inventory', installed: false })).toBe(downloading);
  });

  it('picks up a download already running when the page reopens', () => {
    const state = reduceDownload(INITIAL_DOWNLOAD_STATE, {
      type: 'inventory',
      installed: false,
      active: { variant: 'int8', loaded: 10, total: 100 },
    });
    expect(state).toMatchObject({ kind: 'downloading', variant: 'int8' });
  });

  it('ignores events that do not apply', () => {
    expect(reduceDownload({ kind: 'absent' }, { type: 'proceed' })).toEqual({ kind: 'absent' });
    expect(reduceDownload({ kind: 'absent' }, { type: 'cancelled' })).toEqual({ kind: 'absent' });
    expect(reduceDownload({ kind: 'installed' }, { type: 'space', neededBytes: 1, availableBytes: 0 })).toEqual({ kind: 'installed' });
  });

  it('formats helpers', () => {
    expect(errorReason('download-failed')).toBe('network');
    expect(errorReason('integrity')).toBe('integrity');
    expect(formatDuration(42)).toBe('42 s');
    expect(formatDuration(120)).toBe('2 min');
    expect(formatDuration(125)).toBe('2 min 5 s');
  });
});

describe('downloading text', () => {
  it('keeps one width for the whole download (no jumping digits or decimals)', () => {
    const total = 42_044_386;
    const widths = new Set<number>();
    for (let loaded = 0; loaded < total; loaded += 1_234_567) {
      widths.add(downloadingText(loaded, total, 3_456_789).length);
    }
    expect(widths.size).toBe(1);
    expect(downloadingText(0, total)).toBe('Downloading… \u2007\u20070% · \u20070 of 42 MB');
    expect(downloadingText(total, total)).toBe('Downloading… 100% · 42 of 42 MB');
  });
});
