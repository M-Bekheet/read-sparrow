// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AutoScroll } from '../scroll/auto-scroll';

class FakeWindow extends EventTarget {
  scrollY = 400;
  scrolls: Array<{ top: number; behavior: string | undefined }> = [];

  scrollTo(options: ScrollToOptions): void {
    this.scrolls.push({ top: options.top ?? 0, behavior: options.behavior });
  }
}

describe('AutoScroll', () => {
  let window: FakeWindow;
  let suspended: boolean[];
  let now: number;
  let auto: AutoScroll;

  beforeEach(() => {
    window = new FakeWindow();
    suspended = [];
    now = 1000;
    auto = new AutoScroll({
      window: window as unknown as Window,
      getMetrics: () => ({ viewportHeight: 1000, playerBottom: 60 }),
      scrollTo: (top, behavior) => window.scrollTo({ top, behavior }),
      onSuspendedChange: (value) => suspended.push(value),
      prefersReducedMotion: () => false,
      now: () => now,
    });
    auto.attach();
  });

  it('scrolls at most once per sentence and only when outside the band', () => {
    // Band: top 246, bottom 798. A sentence at y=900 is outside.
    auto.update({ top: 900, bottom: 940 }, 's1', false);
    expect(window.scrolls).toHaveLength(1);
    expect(window.scrolls[0]?.behavior).toBe('smooth');
    // Band centre 530; sentence centre 920 -> delta 390; scrollY 400 -> 790.
    expect(window.scrolls[0]?.top).toBeCloseTo(790, 5);

    now += 100;
    auto.update({ top: 900, bottom: 940 }, 's1', false);
    expect(window.scrolls).toHaveLength(1);

    auto.update({ top: 400, bottom: 440 }, 's2', true);
    expect(window.scrolls).toHaveLength(1);
  });

  it('uses instant scrolling with prefers-reduced-motion', () => {
    auto.destroy();
    auto = new AutoScroll({
      window: window as unknown as Window,
      getMetrics: () => ({ viewportHeight: 1000, playerBottom: 60 }),
      scrollTo: (top, behavior) => window.scrollTo({ top, behavior }),
      onSuspendedChange: (value) => suspended.push(value),
      prefersReducedMotion: () => true,
      now: () => now,
    });
    auto.attach();
    auto.update({ top: 100, bottom: 140 }, 's1', false);
    expect(window.scrolls[0]?.behavior).toBe('instant');
  });

  it('suspends on wheel input and resumes at the next block (HL-4)', () => {
    window.dispatchEvent(new Event('wheel'));
    expect(suspended).toEqual([true]);
    expect(auto.suspended).toBe(true);

    auto.update({ top: 900, bottom: 940 }, 's2', false);
    expect(window.scrolls).toHaveLength(0);

    now += 10;
    auto.update({ top: 900, bottom: 940 }, 's3', true);
    expect(suspended).toEqual([true, false]);
    expect(window.scrolls).toHaveLength(1);
  });

  it('resumes immediately when the chip is used', () => {
    window.dispatchEvent(new Event('touchmove'));
    expect(auto.suspended).toBe(true);
    auto.resumeTo({ top: 900, bottom: 940 });
    expect(auto.suspended).toBe(false);
    expect(suspended).toEqual([true, false]);
    expect(window.scrolls[0]?.behavior).toBe('instant');
  });

  it('ignores scroll events caused by its own programmatic scroll', () => {
    auto.update({ top: 900, bottom: 940 }, 's1', false);
    expect(auto.suspended).toBe(false);

    now += 100;
    window.dispatchEvent(new Event('scroll'));
    expect(auto.suspended).toBe(false);

    now += 2000;
    window.dispatchEvent(new Event('scroll'));
    expect(auto.suspended).toBe(true);
  });

  it('suspends on page-scrolling keys but not on form controls', () => {
    const input = document.createElement('input');
    document.body.appendChild(input);
    const onInput = new Event('keydown', { bubbles: true });
    Object.defineProperty(onInput, 'key', { value: 'PageDown' });
    input.dispatchEvent(onInput);
    expect(auto.suspended).toBe(false);

    const onWindow = new Event('keydown');
    Object.defineProperty(onWindow, 'key', { value: 'PageDown' });
    window.dispatchEvent(onWindow);
    expect(auto.suspended).toBe(true);
  });

  it('does nothing when disabled and clears the chip state (HL-6)', () => {
    window.dispatchEvent(new Event('wheel'));
    expect(auto.suspended).toBe(true);
    auto.setEnabled(false);
    expect(auto.suspended).toBe(false);
    expect(suspended).toEqual([true, false]);

    auto.update({ top: 900, bottom: 940 }, 's1', false);
    expect(window.scrolls).toHaveLength(0);

    auto.setEnabled(true);
    auto.update({ top: 900, bottom: 940 }, 's1', false);
    expect(window.scrolls).toHaveLength(1);
  });

  it('reset() re-centres a new extraction and clears a suspension', () => {
    window.dispatchEvent(new Event('wheel'));
    expect(auto.suspended).toBe(true);
    auto.reset();
    expect(auto.suspended).toBe(false);
    expect(suspended).toEqual([true, false]);
    auto.update({ top: 900, bottom: 940 }, 's9', false);
    expect(window.scrolls).toHaveLength(1);
  });

  it('stops listening after destroy', () => {
    const remove = vi.spyOn(window, 'removeEventListener');
    auto.destroy();
    expect(remove).toHaveBeenCalled();
    window.dispatchEvent(new Event('wheel'));
    expect(auto.suspended).toBe(false);
  });
});
