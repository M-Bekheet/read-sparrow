/**
 * Pure viewport-band math for auto-scroll (HL-3, HL-4, "the player never covers the reading
 * position"). Kept free of DOM and timers so the decisions can be unit-tested.
 */

export interface RectLike {
  top: number;
  bottom: number;
}

export interface ReadingBand {
  /** Top of the middle-60% band, below the player. */
  top: number;
  /** Bottom of the middle-60% band, above the viewport edge. */
  bottom: number;
  /** Vertical centre of the comfortable reading area (the middle third). */
  center: number;
  /** Usable area edges, exposed for tests. */
  usableTop: number;
  usableBottom: number;
}

export const BAND_MARGIN = 24;

/**
 * The comfortable reading area excludes the floating player at the top and a small margin at the
 * bottom. The middle 60% of that area is the band a sentence must stay inside; scrolling re-centres
 * it in the middle third.
 */
export function readingBand(viewportHeight: number, playerBottom: number, margin = BAND_MARGIN): ReadingBand {
  const height = Math.max(0, viewportHeight);
  const clampedMargin = Math.max(0, margin);
  const usableTop = Math.min(Math.max(0, playerBottom) + clampedMargin, Math.max(0, height - clampedMargin));
  const usableBottom = Math.max(usableTop, height - clampedMargin);
  const usable = usableBottom - usableTop;
  return {
    usableTop,
    usableBottom,
    top: usableTop + usable * 0.2,
    bottom: usableTop + usable * 0.8,
    center: usableTop + usable * 0.5,
  };
}

/** True when any part of the sentence sits outside the band (including a sentence taller than it). */
export function isOutsideBand(rect: RectLike, band: ReadingBand): boolean {
  return rect.top < band.top || rect.bottom > band.bottom;
}

/** Vertical distance to scroll so the sentence's centre lands in the middle third. */
export function scrollDelta(rect: RectLike, band: ReadingBand): number {
  return (rect.top + rect.bottom) / 2 - band.center;
}

export type ScrollBehavior = 'auto' | 'smooth' | 'instant';

export function autoScrollBehavior(prefersReducedMotion: boolean): ScrollBehavior {
  return prefersReducedMotion ? 'instant' : 'smooth';
}

export interface AutoScrollDecisionInput {
  enabled: boolean;
  suspended: boolean;
  sentenceId: string;
  /** Sentence the last automatic scroll was performed for, if any. */
  scrolledFor: string | null;
  outsideBand: boolean;
  /** True for the first sentence of a block. No longer resumes a suspension (see decideAutoScroll). */
  blockStart: boolean;
}

export interface AutoScrollDecision {
  scroll: boolean;
  suspended: boolean;
  markScrolled: boolean;
}

/**
 * Decides what one position update does. At most one scroll is performed per sentence. Two modes:
 * following (scroll when the sentence leaves the band) and suspended (the user took over the
 * scroll position: never scroll). Only an explicit action leaves the suspended mode (the "Follow
 * reading" button, a double-click seek, a new reading), never the reading reaching a new block or
 * the sentence happening to come back into view: either would take the page away from the user.
 */
export function decideAutoScroll(input: AutoScrollDecisionInput): AutoScrollDecision {
  if (!input.enabled) return { scroll: false, suspended: false, markScrolled: false };
  if (input.suspended) return { scroll: false, suspended: true, markScrolled: false };
  if (input.scrolledFor === input.sentenceId) {
    return { scroll: false, suspended: false, markScrolled: false };
  }
  return input.outsideBand
    ? { scroll: true, suspended: false, markScrolled: true }
    : { scroll: false, suspended: false, markScrolled: false };
}

const SCROLL_KEYS = new Set([
  ' ',
  'Spacebar',
  'PageUp',
  'PageDown',
  'Home',
  'End',
  'ArrowUp',
  'ArrowDown',
]);

/** True when a keydown is the user scrolling the page themselves. */
export function isUserScrollKey(key: string): boolean {
  return SCROLL_KEYS.has(key);
}

/** A scroll event is ours while the programmatic window is open, and the user's after it. */
export function isUserScrollEvent(now: number, programmaticUntil: number): boolean {
  return now >= programmaticUntil;
}
