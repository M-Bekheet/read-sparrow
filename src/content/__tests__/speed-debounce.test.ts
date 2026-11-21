import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DebouncedValue } from '../ui/debounce';

describe('DebouncedValue', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('collapses a drag through ten values into one command (AC-SP-2)', () => {
    const emitted: number[] = [];
    const debounced = new DebouncedValue<number>({ delayMs: 250, emit: (value) => emitted.push(value) });

    for (let tenths = 5; tenths <= 14; tenths += 1) {
      debounced.push(tenths / 10);
    }
    expect(emitted).toEqual([]);

    vi.advanceTimersByTime(250);
    expect(emitted).toEqual([1.4]);
  });

  it('flushes immediately on release and does not emit twice', () => {
    const emitted: number[] = [];
    const debounced = new DebouncedValue<number>({ delayMs: 250, emit: (value) => emitted.push(value) });

    debounced.push(1.5);
    debounced.flush();
    expect(emitted).toEqual([1.5]);

    vi.advanceTimersByTime(500);
    expect(emitted).toEqual([1.5]);

    // Same value again: no command, so the controller is not interrupted needlessly.
    debounced.push(1.5);
    debounced.flush();
    expect(emitted).toEqual([1.5]);
  });

  it('sends intermediate values during a slow drag then the final one', () => {
    const emitted: number[] = [];
    const debounced = new DebouncedValue<number>({ delayMs: 250, emit: (value) => emitted.push(value) });

    debounced.push(0.8);
    vi.advanceTimersByTime(250);
    debounced.push(0.9);
    vi.advanceTimersByTime(250);
    debounced.push(1.2);
    debounced.flush();
    expect(emitted).toEqual([0.8, 0.9, 1.2]);
  });

  it('cancel drops the pending value', () => {
    const emitted: number[] = [];
    const debounced = new DebouncedValue<number>({ delayMs: 250, emit: (value) => emitted.push(value) });

    debounced.push(1.7);
    debounced.cancel();
    vi.advanceTimersByTime(500);
    expect(emitted).toEqual([]);
  });
});
