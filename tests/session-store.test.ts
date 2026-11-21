import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearRestrictedReason,
  forgetSession,
  forgetTab,
  getRestrictedReason,
  getSessionTab,
  getTabSession,
  rememberSessionTab,
  setRestrictedReason,
} from '../src/shared/session-store';

/** Minimal in-memory `chrome.storage.session`, enough for the router's bookkeeping. */
function installStorage(): Map<string, unknown> {
  const data = new Map<string, unknown>();
  const area = {
    async get(keys: string | string[]): Promise<Record<string, unknown>> {
      const list = Array.isArray(keys) ? keys : [keys];
      const result: Record<string, unknown> = {};
      for (const key of list) {
        if (data.has(key)) result[key] = data.get(key);
      }
      return result;
    },
    async set(items: Record<string, unknown>): Promise<void> {
      for (const [key, value] of Object.entries(items)) data.set(key, value);
    },
    async remove(keys: string | string[]): Promise<void> {
      for (const key of Array.isArray(keys) ? keys : [keys]) data.delete(key);
    },
  };
  vi.stubGlobal('chrome', { storage: { session: area } });
  return data;
}

beforeEach(() => {
  installStorage();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('session ↔ tab bookkeeping', () => {
  it('remembers and reads both directions', async () => {
    await rememberSessionTab('ra_a', 7);
    expect(await getTabSession(7)).toBe('ra_a');
    expect(await getSessionTab('ra_a')).toBe(7);
    expect(await getSessionTab('ra_missing')).toBeNull();
    expect(await getTabSession(8)).toBeNull();
  });

  it('does not wipe a newer session mapping for the same tab', async () => {
    await rememberSessionTab('ra_old', 7);
    await rememberSessionTab('ra_new', 7);

    await forgetSession('ra_old', 7);
    expect(await getSessionTab('ra_old')).toBeNull();
    // The tab now belongs to the new session and must keep routing its events.
    expect(await getTabSession(7)).toBe('ra_new');

    await forgetSession('ra_new', 7);
    expect(await getTabSession(7)).toBeNull();
    expect(await getSessionTab('ra_new')).toBeNull();
  });

  it('forgetTab removes both directions and leaves other tabs alone', async () => {
    await rememberSessionTab('ra_a', 7);
    await rememberSessionTab('ra_b', 8);
    await forgetTab(7);
    expect(await getTabSession(7)).toBeNull();
    expect(await getSessionTab('ra_a')).toBeNull();
    expect(await getTabSession(8)).toBe('ra_b');
  });

  it('stores and clears the restricted-page reason per tab', async () => {
    await setRestrictedReason(3, "Chrome doesn't allow extensions to read this page.");
    expect(await getRestrictedReason(3)).toContain("doesn't allow");
    await clearRestrictedReason(3);
    expect(await getRestrictedReason(3)).toBeNull();
  });
});
