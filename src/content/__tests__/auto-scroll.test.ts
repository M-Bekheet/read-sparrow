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

  it('suspends on wheel input and stays suspended at the next block and back in view (HL-4)', () => {
    window.dispatchEvent(new Event('wheel'));
    expect(suspended).toEqual([true]);
    expect(auto.suspended).toBe(true);

    auto.update({ top: 900, bottom: 940 }, 's2', false);
    now += 10;
    // A new paragraph starting does not take the page back from the user...
    auto.update({ top: 900, bottom: 940 }, 's3', true);
    // ...and neither does the sentence coming back into the band by itself.
    auto.update({ top: 500, bottom: 540 }, 's4', false);
    expect(window.scrolls).toHaveLength(0);
    expect(suspended).toEqual([true]);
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

  it('follows again after the button is used, from the next sentence on', () => {
    window.dispatchEvent(new Event('wheel'));
    auto.resumeTo({ top: 900, bottom: 940 });
    expect(window.scrolls).toHaveLength(1);
    now += 10;
    auto.update({ top: 900, bottom: 940 }, 's5', false);
    expect(window.scrolls).toHaveLength(2);
  });

  it('closes the programmatic window at scrollend, so a user scroll right after counts', () => {
    auto.update({ top: 900, bottom: 940 }, 's1', false);
    now += 50;
    window.dispatchEvent(new Event('scroll'));
    expect(auto.suspended).toBe(false);
    window.dispatchEvent(new Event('scrollend'));
    now += 50;
    window.dispatchEvent(new Event('scroll'));
    expect(auto.suspended).toBe(true);
  });

  it('suspends on a press on the page scrollbar, even during its own smooth scroll', () => {
    const root = document.documentElement;
    Object.defineProperty(window, 'document', { value: document });
    Object.defineProperty(root, 'clientWidth', { value: 1000, configurable: true });
    Object.defineProperty(root, 'clientHeight', { value: 800, configurable: true });
    auto.update({ top: 900, bottom: 940 }, 's1', false);

    const inPage = new Event('pointerdown', { bubbles: true });
    Object.assign(inPage, { clientX: 500, clientY: 300 });
    root.dispatchEvent(inPage);
    window.dispatchEvent(inPage);
    expect(auto.suspended).toBe(false);

    const onBar = new Event('pointerdown');
    Object.defineProperty(onBar, 'target', { value: root });
    Object.assign(onBar, { clientX: 1005, clientY: 300 });
    window.dispatchEvent(onBar);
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
