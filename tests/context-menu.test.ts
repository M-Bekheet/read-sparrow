import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  READ_FROM_HERE_MENU_ID,
  READ_FROM_HERE_PATTERNS,
  createReadFromHereMenu,
  readFromHereRequest,
  type MenusApi,
} from '../src/background/context-menu';
import { ACTION_CHANNEL, isActionEnvelope, isTabAction } from '../src/shared/control';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('"Read from here" menu item', () => {
  it('replaces any previous item, then creates one for pages and selections on readable URLs', async () => {
    vi.stubGlobal('chrome', { runtime: { lastError: undefined } });
    const calls: string[] = [];
    const create = vi.fn((_properties: unknown, callback?: () => void) => {
      calls.push('create');
      callback?.();
    });
    const menus: MenusApi = {
      create,
      removeAll: vi.fn(async () => {
        calls.push('removeAll');
      }),
      onClicked: { addListener: vi.fn() },
    };
    await createReadFromHereMenu(menus);
    expect(calls).toEqual(['removeAll', 'create']);
    expect(create.mock.calls[0]?.[0]).toEqual({
      id: READ_FROM_HERE_MENU_ID,
      title: 'Read from here',
      contexts: ['page', 'selection', 'link', 'frame'],
      documentUrlPatterns: ['http://*/*', 'https://*/*', 'file:///*'],
    });
    // Never the browser's own pages, other extensions, or this extension's settings pages.
    expect(READ_FROM_HERE_PATTERNS.some((pattern) => /extension|chrome:|about:/.test(pattern))).toBe(false);
  });

  it('turns a click into the content script request', () => {
    expect(readFromHereRequest({ menuItemId: 'other', frameId: 0 })).toBeNull();
    expect(readFromHereRequest({ menuItemId: READ_FROM_HERE_MENU_ID, frameId: 0 })).toEqual({ selection: false, frameId: 0 });
    expect(readFromHereRequest({ menuItemId: READ_FROM_HERE_MENU_ID, frameId: 4, selectionText: 'the mill' })).toEqual({
      selection: true,
      frameId: 4,
    });
    // Whitespace-only selections are not a place to start.
    expect(readFromHereRequest({ menuItemId: READ_FROM_HERE_MENU_ID, selectionText: '  \n' })).toEqual({ selection: false, frameId: 0 });
    // Firefox adds the right-clicked element's id.
    expect(readFromHereRequest({ menuItemId: READ_FROM_HERE_MENU_ID, frameId: 0, targetElementId: 12 })).toEqual({
      selection: false,
      frameId: 0,
      targetElementId: 12,
    });
    expect(readFromHereRequest({ menuItemId: READ_FROM_HERE_MENU_ID, frameId: -1, targetElementId: 1.5 })).toEqual({
      selection: false,
      frameId: 0,
    });
  });
});

describe('action envelopes', () => {
  it('accepts toggle and well-formed readFromHere, nothing else', () => {
    expect(isActionEnvelope({ channel: ACTION_CHANNEL, action: 'toggle' })).toBe(true);
    expect(
      isActionEnvelope({ channel: ACTION_CHANNEL, action: 'readFromHere', request: { selection: true, frameId: 0, targetElementId: 3 } }),
    ).toBe(true);
    expect(isActionEnvelope({ channel: 'other', action: 'toggle' })).toBe(false);
    expect(isActionEnvelope({ channel: ACTION_CHANNEL, action: 'readFromHere' })).toBe(false);
    expect(isActionEnvelope({ channel: ACTION_CHANNEL, action: 'readFromHere', request: { selection: 'yes', frameId: 0 } })).toBe(false);
    expect(isActionEnvelope({ channel: ACTION_CHANNEL, action: 'readFromHere', request: { selection: false, frameId: -1 } })).toBe(false);
    expect(
      isActionEnvelope({ channel: ACTION_CHANNEL, action: 'readFromHere', request: { selection: false, frameId: 0, targetElementId: 'x' } }),
    ).toBe(false);
    expect(isTabAction({ action: 'seek' })).toBe(false);
    expect(isTabAction(null)).toBe(false);
  });
});
