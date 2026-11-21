/**
 * Service worker: the router.
 *
 * It owns the toolbar action and the keyboard shortcut, injects the content script, creates the
 * offscreen document on demand and relays messages between the content script and the offscreen
 * controller. It keeps no state in memory that matters: tab/session mappings and restricted-page
 * reasons live in `chrome.storage.session` (see shared/session-store.ts).
 */

import { classifyPageUrl } from '../shared/restricted';
import type { ContentCommand, OffscreenEvent } from '../shared/messages';
import { isContentCommand } from '../shared/messages';
import {
  CONTENT_PORT_NAME,
  isContentEventEnvelope,
  typedPort,
  type TypedPort,
} from '../shared/messaging';
import {
  clearRestrictedReason,
  forgetSession,
  forgetTab,
  getSessionTab,
  getTabSession,
  rememberSessionTab,
  setRestrictedReason,
} from '../shared/session-store';
import { hasOffscreenDocument, ensureOffscreenDocument, sendCommandToOffscreen } from './offscreen';

const RESTRICTED_POPUP = 'popup.html';
const DEFAULT_RESTRICTED_MESSAGE = "Chrome doesn't allow extensions to read this page.";

/**
 * Live content ports, keyed by tab. This is transport bookkeeping only: losing it (service worker
 * restart) falls back to `chrome.tabs.sendMessage`, which the content script also listens for.
 */
const tabPorts = new Map<number, TypedPort<OffscreenEvent, ContentCommand>>();

// --- toolbar action / shortcut ------------------------------------------------------------------

async function markRestricted(tabId: number, message: string): Promise<void> {
  await setRestrictedReason(tabId, message);
  await chrome.action.setPopup({ tabId, popup: RESTRICTED_POPUP });
  await chrome.action.setBadgeBackgroundColor({ tabId, color: '#b3261e' });
  await chrome.action.setBadgeText({ tabId, text: '!' });
}

async function clearRestricted(tabId: number): Promise<void> {
  await clearRestrictedReason(tabId);
  await chrome.action.setPopup({ tabId, popup: '' });
  await chrome.action.setBadgeText({ tabId, text: '' });
}

async function openRestrictedPopup(tab: chrome.tabs.Tab): Promise<void> {
  try {
    await chrome.action.openPopup({ windowId: tab.windowId });
  } catch {
    // openPopup needs Chrome 127+ and a user gesture; if it fails the next click shows the popup.
  }
}

/** Starts or toggles reading on a tab, or explains why the page cannot be read. */
async function activateTab(tab: chrome.tabs.Tab): Promise<void> {
  const tabId = tab.id;
  if (tabId === undefined) return;

  const access = classifyPageUrl(tab.url);
  if (access.restricted) {
    await markRestricted(tabId, access.message ?? DEFAULT_RESTRICTED_MESSAGE);
    await openRestrictedPopup(tab);
    return;
  }

  await clearRestricted(tabId);
  try {
    // The offscreen document must exist (or be starting) before the content script sends its
    // startSession, otherwise the first command would race with document creation.
    await ensureOffscreenDocument();
    await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
  } catch {
    // activeTab can still be refused (e.g. file:// without file access); explain it.
    await markRestricted(tabId, "Chrome didn't allow this extension to read this page.");
    await openRestrictedPopup(tab);
  }
}

chrome.action.onClicked.addListener((tab) => {
  void activateTab(tab).catch(() => {
    // Tab closed between the click and the injection; nothing useful to do.
  });
});

chrome.commands.onCommand.addListener((command) => {
  if (command !== 'toggle-reading') return;
  void (async () => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (tab !== undefined) await activateTab(tab);
  })().catch(() => {
    // Same as above: the tab may have gone away mid-flight.
  });
});

// --- content → offscreen relay ------------------------------------------------------------------

async function forwardCommand(tabId: number, command: ContentCommand): Promise<void> {
  if (command.type === 'stop') {
    await forgetSession(command.sessionId, tabId);
  } else {
    if (command.type === 'startSession') {
      // A new session replaces the tab's previous one; do not leave its mapping behind.
      const previous = await getTabSession(tabId);
      if (previous !== null && previous !== command.sessionId) await forgetSession(previous, tabId);
    }
    await rememberSessionTab(command.sessionId, tabId);
  }
  try {
    await sendCommandToOffscreen(command);
  } catch {
    // The offscreen document could not be reached (e.g. the extension is reloading). The content
    // script keeps its session; a later action re-creates the document and starts a new session.
  }
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== CONTENT_PORT_NAME) return;
  const tabId = port.sender?.tab?.id;
  if (tabId === undefined) {
    port.disconnect();
    return;
  }

  const typed = typedPort<OffscreenEvent, ContentCommand>(port, isContentCommand);
  tabPorts.set(tabId, typed);
  typed.onMessage((command) => {
    void forwardCommand(tabId, command);
  });
  typed.onDisconnect(() => {
    if (tabPorts.get(tabId) === typed) tabPorts.delete(tabId);
    void onTabGone(tabId);
  });
});

/** Sends a `stop` for the tab's session when the tab (or its port) disappears. */
async function onTabGone(tabId: number): Promise<void> {
  const sessionId = await getTabSession(tabId);
  await forgetTab(tabId);
  await clearRestrictedReason(tabId);
  if (sessionId === null) return;
  if (!(await hasOffscreenDocument())) return;
  try {
    await sendCommandToOffscreen({ type: 'stop', sessionId, generationId: 0 });
  } catch {
    // Nothing to stop if the offscreen document is already gone.
  }
}

chrome.tabs.onRemoved.addListener((tabId) => {
  void onTabGone(tabId);
});

// --- offscreen → content relay ------------------------------------------------------------------

async function relayEvent(event: OffscreenEvent): Promise<void> {
  const tabId = await getSessionTab(event.sessionId);
  if (tabId === null) return;

  const port = tabPorts.get(tabId);
  if (port !== undefined) {
    port.post(event);
  } else {
    try {
      // Fallback after a service-worker restart or when the port has not been re-established.
      await chrome.tabs.sendMessage(tabId, event);
    } catch {
      // No content script in the tab (navigated away or closed): nothing to deliver.
    }
  }

  if (event.type === 'state' && event.state === 'idle') {
    await forgetSession(event.sessionId, tabId);
  }
}

chrome.runtime.onMessage.addListener((raw: unknown) => {
  if (!isContentEventEnvelope(raw)) return false;
  void relayEvent(raw.event);
  return false;
});
