/**
 * Auto-scroll controller (HL-3, HL-4, HL-6).
 *
 * - One `getBoundingClientRect()` per sentence change comes from the caller; this module only does
 *   arithmetic with it.
 * - At most one page scroll per sentence.
 * - Wheel, touch, scroll keys and scrollbar drags (scroll events that are not ours) suspend
 *   auto-scroll and surface the "Back to reading position" chip; the chip or the next block start
 *   resumes it.
 */

import {
  autoScrollBehavior,
  decideAutoScroll,
  isOutsideBand,
  isUserScrollEvent,
  isUserScrollKey,
  readingBand,
  scrollDelta,
  type RectLike,
} from './math';

export interface AutoScrollMetrics {
  viewportHeight: number;
  /** Bottom edge of the floating player; reading text must stay below it. */
  playerBottom: number;
}

export interface AutoScrollOptions {
  window: Window;
  getMetrics: () => AutoScrollMetrics;
  scrollTo: (top: number, behavior: ReturnType<typeof autoScrollBehavior>) => void;
  onSuspendedChange: (suspended: boolean) => void;
  prefersReducedMotion?: () => boolean;
  now?: () => number;
}

/** How long a programmatic scroll is trusted before scroll events count as user input. */
const PROGRAMMATIC_WINDOW_MS = 900;

export class AutoScroll {
  private readonly window: Window;
  private readonly getMetrics: () => AutoScrollMetrics;
  private readonly scrollTo: AutoScrollOptions['scrollTo'];
  private readonly onSuspendedChange: (suspended: boolean) => void;
  private readonly prefersReducedMotion: () => boolean;
  private readonly now: () => number;

  private attached = false;
  private enabled = true;
  private suspendedState = false;
  private scrolledFor: string | null = null;
  private programmaticUntil = 0;

  constructor(options: AutoScrollOptions) {
    this.window = options.window;
    this.getMetrics = options.getMetrics;
    this.scrollTo = options.scrollTo;
    this.onSuspendedChange = options.onSuspendedChange;
    this.prefersReducedMotion = options.prefersReducedMotion ?? (() => false);
    this.now = options.now ?? (() => Date.now());
  }

  get suspended(): boolean {
    return this.suspendedState;
  }

  get isEnabled(): boolean {
    return this.enabled;
  }

  attach(): void {
    if (this.attached) return;
    this.attached = true;
    this.window.addEventListener('wheel', this.handleUserInput, { passive: true });
    this.window.addEventListener('touchmove', this.handleUserInput, { passive: true });
    this.window.addEventListener('keydown', this.handleKeyDown);
    this.window.addEventListener('scroll', this.handleScroll, { passive: true });
  }

  destroy(): void {
    if (!this.attached) return;
    this.attached = false;
    this.window.removeEventListener('wheel', this.handleUserInput);
    this.window.removeEventListener('touchmove', this.handleUserInput);
    this.window.removeEventListener('keydown', this.handleKeyDown);
    this.window.removeEventListener('scroll', this.handleScroll);
  }

  /** HL-6: `settings.autoScroll = false` disables scrolling and the chip entirely. */
  setEnabled(enabled: boolean): void {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    this.scrolledFor = null;
    if (!enabled) this.setSuspended(false);
  }

  /**
   * Called for every position message. `rect` is only provided when the sentence changed, so a
   * word-by-word update never reads layout.
   */
  update(rect: RectLike | null, sentenceId: string, blockStart: boolean): void {
    if (!this.enabled) return;
    const metrics = this.getMetrics();
    const band = readingBand(metrics.viewportHeight, metrics.playerBottom);
    const decision = decideAutoScroll({
      enabled: this.enabled,
      suspended: this.suspendedState,
      sentenceId,
      scrolledFor: this.scrolledFor,
      outsideBand: rect !== null && isOutsideBand(rect, band),
      blockStart,
    });

    if (decision.suspended !== this.suspendedState) this.setSuspended(decision.suspended);
    if (!decision.scroll || rect === null) return;
    const delta = scrollDelta(rect, band);
    if (!Number.isFinite(delta) || Math.abs(delta) < 2) return;
    if (decision.markScrolled) this.scrolledFor = sentenceId;
    this.programmaticUntil = this.now() + PROGRAMMATIC_WINDOW_MS;
    this.scrollTo(this.window.scrollY + delta, autoScrollBehavior(this.prefersReducedMotion()));
  }

  /** The "Back to reading position" chip: jump straight back to the current sentence. */
  resumeTo(rect: RectLike | null): void {
    this.scrolledFor = null;
    this.setSuspended(false);
    if (rect === null) return;
    const metrics = this.getMetrics();
    const band = readingBand(metrics.viewportHeight, metrics.playerBottom);
    const delta = scrollDelta(rect, band);
    if (!Number.isFinite(delta) || Math.abs(delta) < 2) return;
    this.programmaticUntil = this.now() + PROGRAMMATIC_WINDOW_MS;
    this.scrollTo(this.window.scrollY + delta, 'instant');
  }

  /** Forgets the per-sentence scroll and any suspension (a new extraction starts fresh). */
  reset(): void {
    this.scrolledFor = null;
    this.programmaticUntil = 0;
    this.setSuspended(false);
  }

  private setSuspended(suspended: boolean): void {
    if (this.suspendedState === suspended) return;
    this.suspendedState = suspended;
    this.onSuspendedChange(suspended);
  }

  private suspend(): void {
    if (!this.enabled) return;
    this.scrolledFor = null;
    this.setSuspended(true);
  }

  private readonly handleUserInput = (): void => {
    this.suspend();
  };

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (!isUserScrollKey(event.key)) return;
    const target = event.target;
    const element = target instanceof Element ? target : null;
    const tag = element?.tagName ?? '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (element !== null && element.closest('[contenteditable]:not([contenteditable="false"])') !== null) {
      return;
    }
    this.suspend();
  };

  private readonly handleScroll = (): void => {
    if (isUserScrollEvent(this.now(), this.programmaticUntil)) this.suspend();
  };
}
