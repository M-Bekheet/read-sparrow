/**
 * "Read from here" in the page's right-click menu (`contextMenus` in Chrome, `menus` in Firefox,
 * which content scripts need for `menus.getTargetElement`).
 *
 * The item is created once per install/update (both browsers keep menus of a service worker or
 * event page across restarts). A click is a user gesture: it grants activeTab like the toolbar
 * button, and the service worker reads the tab through the same path (`activateTab`) with a
 * `readFromHere` action instead of `toggle`. Where in the page to start is the content script's
 * job (src/content/read-from-here.ts).
 */

import type { ReadFromHereRequest } from '../shared/control';

export const READ_FROM_HERE_MENU_ID = 'read-from-here';
export const READ_FROM_HERE_TITLE = 'Read from here';
/** Pages the content script can read (not the browser's own pages or other extensions). */
export const READ_FROM_HERE_PATTERNS = ['http://*/*', 'https://*/*', 'file:///*'];

/** The click data both browsers send (Firefox adds `targetElementId`). */
export interface MenuClickInfo {
  menuItemId: string | number;
  frameId?: number;
  selectionText?: string;
  targetElementId?: number;
}

export interface MenusApi {
  create(properties: chrome.contextMenus.CreateProperties, callback?: () => void): unknown;
  removeAll(): Promise<void>;
  onClicked: {
    addListener(callback: (info: MenuClickInfo, tab?: chrome.tabs.Tab) => void): void;
  };
}

export function menusApi(): MenusApi {
  // Compile-time branch: Firefox's namespace for the `menus` permission.
  if (__BROWSER__ === 'firefox') return (chrome as unknown as { menus: MenusApi }).menus;
  return chrome.contextMenus as unknown as MenusApi;
}

export async function createReadFromHereMenu(menus: MenusApi = menusApi()): Promise<void> {
  // Replaces the item from a previous version instead of failing on a duplicate id.
  await menus.removeAll();
  menus.create(
    {
      id: READ_FROM_HERE_MENU_ID,
      title: READ_FROM_HERE_TITLE,
      // 'page' alone misses a right-click on a link (both browsers) and, in Firefox, anywhere in a
      // frame; links in an article and same-origin frames are places to read from.
      contexts: ['page', 'selection', 'link', 'frame'],
      documentUrlPatterns: READ_FROM_HERE_PATTERNS,
    },
    () => {
      // Read lastError so a failure is not reported as unchecked; there is nothing to retry.
      void chrome.runtime.lastError;
    },
  );
}

/** The request for the content script, or null when the click was not on our item. */
export function readFromHereRequest(info: MenuClickInfo): ReadFromHereRequest | null {
  if (info.menuItemId !== READ_FROM_HERE_MENU_ID) return null;
  const frameId = typeof info.frameId === 'number' && Number.isInteger(info.frameId) && info.frameId >= 0 ? info.frameId : 0;
  return {
    selection: typeof info.selectionText === 'string' && info.selectionText.trim() !== '',
    frameId,
    ...(typeof info.targetElementId === 'number' && Number.isInteger(info.targetElementId)
      ? { targetElementId: info.targetElementId }
      : {}),
  };
}
