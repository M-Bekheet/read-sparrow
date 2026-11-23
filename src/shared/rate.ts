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
