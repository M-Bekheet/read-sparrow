/**
 * Debounced value emitter for the speed slider (AC-SP-2).
 *
 * Dragging through ten values fires `push()` ten times but sends at most one command: the 250 ms
 * trailing debounce collapses the drag, and `flush()` on `change` (pointer release / keyboard step
 * end) sends immediately. Values equal to the last emitted one are dropped.
 */

export type DebounceTimer = ReturnType<typeof setTimeout>;

export interface DebouncedValueOptions<T> {
  delayMs: number;
  emit: (value: T) => void;
  setTimer?: (handler: () => void, delayMs: number) => DebounceTimer;
  clearTimer?: (handle: DebounceTimer) => void;
}

export class DebouncedValue<T> {
  private readonly delayMs: number;
  private readonly emitValue: (value: T) => void;
  private readonly setTimer: (handler: () => void, delayMs: number) => DebounceTimer;
  private readonly clearTimer: (handle: DebounceTimer) => void;

  private timer: DebounceTimer | null = null;
  private pending: { value: T } | null = null;
  private last: { value: T } | null = null;

  constructor(options: DebouncedValueOptions<T>) {
    this.delayMs = options.delayMs;
    this.emitValue = options.emit;
    this.setTimer = options.setTimer ?? ((handler, delayMs) => setTimeout(handler, delayMs));
    this.clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle));
  }

  push(value: T): void {
    this.pending = { value };
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = this.setTimer(() => {
      this.timer = null;
      this.emitPending();
    }, this.delayMs);
  }

  /** Sends the pending value now (slider release / keyboard step). */
  flush(): void {
    if (this.timer !== null) {
      this.clearTimer(this.timer);
      this.timer = null;
    }
    this.emitPending();
  }

  cancel(): void {
    if (this.timer !== null) {
      this.clearTimer(this.timer);
      this.timer = null;
    }
    this.pending = null;
  }

  private emitPending(): void {
    const pending = this.pending;
    this.pending = null;
    if (pending === null) return;
    if (this.last !== null && this.last.value === pending.value) return;
    this.last = pending;
    this.emitValue(pending.value);
  }
}
