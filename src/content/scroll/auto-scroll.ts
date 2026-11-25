/**
 * Auto-scroll controller (HL-3, HL-4, HL-6).
 *
 * - One `getBoundingClientRect()` per sentence change comes from the caller; this module only does
 *   arithmetic with it.
 * - At most one page scroll per sentence.
 * - Two modes: following, and suspended once the user takes over the scroll position. Wheel and
 *   trackpad, touch, page-scrolling keys, a press on the page scrollbar and any other scroll event
 *   that is not ours suspend it. Playback is never touched.
 * - While suspended the player shows "Follow reading"; only that button (`resumeTo`), a
 *   double-click seek or a new extraction (`reset`) follows again. Reaching the next paragraph or
 *   scrolling back to the sentence by hand does not.
 * - Our own scrolls are told apart by a short window opened before each `scrollTo` and closed by
 *   its `scrollend` (or by a timeout where the scroll does not move or the event is missing).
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
    this.window.addEventListener('scrollend', this.handleScrollEnd, { passive: true });
    this.window.addEventListener('pointerdown', this.handlePointerDown, { passive: true });
  }

  destroy(): void {
    if (!this.attached) return;
    this.attached = false;
    this.window.removeEventListener('wheel', this.handleUserInput);
    this.window.removeEventListener('touchmove', this.handleUserInput);
    this.window.removeEventListener('keydown', this.handleKeyDown);
    this.window.removeEventListener('scroll', this.handleScroll);
    this.window.removeEventListener('scrollend', this.handleScrollEnd);
    this.window.removeEventListener('pointerdown', this.handlePointerDown);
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

  /** The "Follow reading" button: jump straight back to the current sentence and follow again. */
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

  /** Our scroll finished: from now on any scroll is the user's (no waiting out the timeout). */
  private readonly handleScrollEnd = (): void => {
    this.programmaticUntil = 0;
  };

  /**
   * A press on the page's own scrollbar (the root element is the target and the point lies past
   * its client area). Chrome reports these; Firefox does not, and there the drag's scroll events
   * suspend instead. Caught here so a drag during one of our smooth scrolls also counts.
   */
  private readonly handlePointerDown = (event: PointerEvent): void => {
    const root = this.window.document?.documentElement;
    if (root === undefined || root === null || event.target !== root) return;
    if (event.clientX >= root.clientWidth || event.clientY >= root.clientHeight) this.suspend();
  };
}
