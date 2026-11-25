/**
 * Download-rate estimation for progress labels ("4.1 MB/s · 12 s left").
 *
 * A sliding window of (time, bytes) samples: the rate is the slope between the oldest and newest
 * sample in the window. Short windows jitter, long ones lag after a network change; 5 s is the
 * usual compromise. No estimate until the window spans at least `minSpanMs`, so the first label is
 * not a wild guess from two samples 10 ms apart.
 */

export interface RateSample {
  at: number;
  loaded: number;
}

export class RateMeter {
  private samples: RateSample[] = [];

  constructor(
    private readonly windowMs = 5_000,
    private readonly minSpanMs = 1_000,
  ) {}

  /** Records a cumulative byte count. A count that goes backwards starts a new measurement. */
  add(at: number, loaded: number): void {
    const last = this.samples[this.samples.length - 1];
    if (last !== undefined && loaded < last.loaded) this.samples = [];
    this.samples.push({ at, loaded });
    const cutoff = at - this.windowMs;
    while (this.samples.length > 2 && (this.samples[1]?.at ?? at) <= cutoff) this.samples.shift();
  }

  reset(): void {
    this.samples = [];
  }

  /** Bytes per second, or undefined while there is not enough data. */
  bytesPerSecond(): number | undefined {
    const first = this.samples[0];
    const last = this.samples[this.samples.length - 1];
    if (first === undefined || last === undefined) return undefined;
    const span = last.at - first.at;
    if (span < this.minSpanMs) return undefined;
    const rate = ((last.loaded - first.loaded) * 1000) / span;
    return Number.isFinite(rate) && rate > 0 ? rate : undefined;
  }
}

/** Seconds left at the given rate, or undefined when unknown. */
export function secondsRemaining(loaded: number, total: number, bytesPerSecond?: number): number | undefined {
  if (bytesPerSecond === undefined || bytesPerSecond <= 0 || total <= 0 || loaded >= total) return undefined;
  return Math.ceil((total - loaded) / bytesPerSecond);
}

/** "4.1 MB/s · 0:12 left", padded with FIGURE SPACEs so its width only changes when it appears. */
export function downloadRateText(loaded: number, total: number, bytesPerSecond?: number): string {
  if (bytesPerSecond === undefined || !Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return '';
  const mbps = Math.min(999.9, bytesPerSecond / 1_000_000);
  const rate = mbps.toFixed(1).padStart(5, '\u2007');
  const left = secondsRemaining(loaded, total, bytesPerSecond);
  if (left === undefined) return `${rate} MB/s`;
  const capped = Math.min(left, 99 * 60 + 59);
  const clock = `${Math.floor(capped / 60)}:${String(capped % 60).padStart(2, '0')}`.padStart(5, '\u2007');
  return `${rate} MB/s · ${clock} left`;
}

/**
 * Gate for high-frequency progress (one event per network read, often several per frame): lets the
 * first update through, then at most one per interval, and always a finished one (loaded >= total)
 * so the last value shown is exact.
 */
export class ProgressGate {
  private lastAt = Number.NEGATIVE_INFINITY;

  constructor(private readonly intervalMs = 100) {}

  pass(now: number, loaded: number, total: number): boolean {
    if (loaded < total && now - this.lastAt < this.intervalMs) return false;
    this.lastAt = now;
    return true;
  }
}
