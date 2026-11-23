import { describe, expect, it, vi } from 'vitest';
import { KEEP_ALIVE_INTERVAL_MS, startKeepAlive } from '../src/background/keep-alive';

describe('Firefox event-page keep-alive', () => {
  it('pings at once and then on an interval shorter than the 30 s idle timeout', () => {
    expect(KEEP_ALIVE_INTERVAL_MS).toBeLessThan(30_000);
    vi.useFakeTimers();
    try {
      const ping = vi.fn(() => Promise.resolve());
      const stop = startKeepAlive({ ping });
      expect(ping).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(KEEP_ALIVE_INTERVAL_MS * 3);
      expect(ping).toHaveBeenCalledTimes(4);
      stop();
      vi.advanceTimersByTime(KEEP_ALIVE_INTERVAL_MS * 3);
      expect(ping).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it('swallows a failed ping (extension reloading)', async () => {
    const ping = vi.fn(() => Promise.reject(new Error('gone')));
    const stop = startKeepAlive({ ping, setInterval: () => 0, clearInterval: () => {} });
    await Promise.resolve();
    expect(ping).toHaveBeenCalledTimes(1);
    stop();
  });
});
