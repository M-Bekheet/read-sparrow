/**
 * Service worker: the router.
 *
 * It owns the toolbar action, the keyboard shortcut and the "Read from here" menu item
 * (context-menu.ts), injects the content script, creates the
 * offscreen document on demand and relays messages between the content script and the offscreen
 * controller. It keeps no state in memory that matters: tab/session mappings and restricted-page
 * reasons live in `chrome.storage.session` (see shared/session-store.ts).
 *
 * Additional responsibilities from the playback task:
 *   - toggle semantics (UI-1, UI-4): an already-injected tab gets the `toggle` action instead of a
 *     second injection, so the same click pauses/resumes;
 *   - the badge mirrors the playback state (PB-7), including the restricted-page `!` (ER-1);
 *   - tab close / navigation stops the session within 200 ms (ER-7) using tabs events and the
 *     content port disconnect (there is no webNavigation permission);
 *   - the settings bridge for the offscreen document (it only has `chrome.runtime`) and the
 *     options-page model status / clear-model relay.
 */

import { classifyPageUrl, injectionFailedMessage } from '../shared/restricted';
import { READER_PAGE, isReaderUrl, readerUrl } from '../shared/pdf-reader';
import { prunePdfHandoffs } from '../shared/pdf-handoff';
import { chromeReaderForTab, isLocalPdf, localPdfReaderUrl, openReaderInTab, requestLocalPdfAccess } from './pdf';
import { createReadFromHereMenu, menusApi, readFromHereRequest } from './context-menu';
import type { ContentCommand, OffscreenEvent, PlaybackState } from '../shared/messages';
import { isContentCommand } from '../shared/messages';
import {
  ACTION_CHANNEL,
  CONTROL_CHANNEL,
  OPEN_OPTIONS_CHANNEL,
  SETTINGS_CHANNEL,
  isActionResponse,
  isControlRequest,
  isTabAction,
  isControlResponse,
  isSettingsRequest,
  type ControlRequest,
  type ControlResponse,
  type SettingsRequest,
  type SettingsResponse,
  type TabAction,
} from '../shared/control';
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
import { getLocalSettings, getSyncSettings, setLocalSettings } from '../shared/settings';
import {
  closeOffscreenDocument,
  ensureOffscreenDocument,
  hasOffscreenDocument,
  sendCommandToOffscreen,
  sendToOffscreen,
} from './offscreen';

const RESTRICTED_POPUP = 'popup.html';

const BADGE_TEXT: Record<PlaybackState, string> = {
  idle: '',
  loadingModel: '…',
  downloadConsent: '…',
  buffering: '…',
  playing: '•',
  paused: 'II',
  finished: '',
  error: '!',
};

/**
 * Live content ports, keyed by tab. This is transport bookkeeping only: losing it (service worker
 * restart) falls back to `chrome.tabs.sendMessage`, which the content script also listens for.
 */
const tabPorts = new Map<number, TypedPort<OffscreenEvent, ContentCommand>>();

// --- badge ---------------------------------------------------------------------------------

async function updateBadge(tabId: number, state: PlaybackState): Promise<void> {
  const text = BADGE_TEXT[state] ?? '';
  try {
    await chrome.action.setBadgeText({ tabId, text });
    if (text === '') return;
    const color = state === 'error' ? '#b3261e' : state === 'paused' ? '#5f6368' : '#1a73e8';
    await chrome.action.setBadgeBackgroundColor({ tabId, color });
  } catch {
    // The tab closed between the event and the badge update.
  }
}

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

const TOGGLE: TabAction = { action: 'toggle' };

/**
 * UI-1 / UI-4: a tab that already runs the content script is told to toggle (play ⇄ pause ⇄ read
 * again) or to read from the right-clicked spot; only a tab without it gets a fresh injection that
 * starts reading immediately.
 */
async function sendAction(tabId: number, action: TabAction): Promise<boolean> {
  try {
    const response: unknown = await chrome.tabs.sendMessage(tabId, { channel: ACTION_CHANNEL, ...action });
    return isActionResponse(response);
  } catch {
    return false;
  }
}

/**
 * Runs in the tab's isolated world just before content.js (self-contained: it is serialized). It
 * writes to `window`, as content.js reads it: in Firefox's content-script sandbox `globalThis` is the
 * sandbox, not `window`.
 */
function leaveLaunch(launch: TabAction): void {
  (window as unknown as Record<string, unknown>)['__readSparrowLaunch'] = launch;
}

/**
 * Starts or toggles reading on a tab (or, for "Read from here", starts at the right-clicked spot),
 * or explains why the page cannot be read. `localAccess` is the answer to the local-files prompt
 * that the click, shortcut or menu listener started synchronously (Chrome, local PDFs only;
 * `requestLocalPdfAccess`).
 */
async function activateTab(
  tab: chrome.tabs.Tab,
  localAccess: Promise<boolean | null> | null = null,
  action: TabAction = TOGGLE,
): Promise<void> {
  const tabId = tab.id;
  if (tabId === undefined) return;

  const readerBase = chrome.runtime.getURL(READER_PAGE);
  if (isReaderUrl(tab.url, readerBase)) {
    // The PDF reader starts reading by itself once the text is ready; afterwards it behaves like
    // any page with the content script.
    await sendAction(tabId, action);
    return;
  }

  const access = classifyPageUrl(tab.url);
  if (access.restricted) {
    await markRestricted(tabId, access.message ?? injectionFailedMessage(tab.url));
    await openRestrictedPopup(tab);
    return;
  }

  await clearRestricted(tabId);
  if (await sendAction(tabId, action)) return;

  try {
    // PDFs open in the reader page (background/pdf.ts). Chrome recognises them by content type,
    // which also covers PDF URLs without ".pdf"; Firefox cannot look inside a PDF tab, so it goes
    // by the URL.
    let reader: string | null = null;
    if (__BROWSER__ === 'chrome') {
      if (isLocalPdf(tab.url)) reader = localPdfReaderUrl(readerBase, tab.url, await (localAccess ?? Promise.resolve(null)));
      else if (tab.url !== undefined) reader = await chromeReaderForTab(tabId, tab.url);
    } else if (access.pdf === true && tab.url !== undefined) {
      reader = readerUrl(readerBase, { src: tab.url });
    }
    // The offscreen document must exist (or be starting) before the content script sends its
    // startSession, otherwise the first command would race with document creation.
    await ensureOffscreenDocument();
    if (reader !== null) {
      // A PDF opens in the reader from the start (the click position belongs to the browser's
      // viewer); double-click seek works there.
      await openReaderInTab(tabId, reader);
      return;
    }
    if (action.action !== 'toggle') {
      await chrome.scripting.executeScript({ target: { tabId }, func: leaveLaunch, args: [action] });
    }
    await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
  } catch {
    // activeTab can still be refused (file:// without file access, Firefox's PDF viewer for a PDF
    // URL without ".pdf"); explain it and point to the PDF reader.
    await markRestricted(tabId, injectionFailedMessage(tab.url));
    await openRestrictedPopup(tab);
  }
}

// PDF handoffs nobody picked up (tab closed mid-navigation) are dropped on every wake-up.
void prunePdfHandoffs().catch(() => {});

// Onboarding: once, right after installation (not on updates or browser restarts).
chrome.runtime.onInstalled.addListener((details) => {
  // Menus persist across restarts in both browsers; (re)create the item on install and update.
  void createReadFromHereMenu().catch(() => {});
  if (details.reason !== 'install') return;
  void chrome.tabs.create({ url: chrome.runtime.getURL('welcome.html') }).catch(() => {});
});

// Fake-engine and test-hook builds only (folded away otherwise): e2e cannot click the toolbar
// button or a menu item, so tests ask for the same activation on a tab by id (with the menu's
// request for "Read from here").
if (__FAKE_ENGINE__ || __TEST_HOOK__) {
  chrome.runtime.onMessage.addListener((raw: unknown) => {
    const message = raw as { channel?: unknown; tabId?: unknown; action?: unknown } | null;
    if (message?.channel !== 'read-aloud:test-activate' || typeof message.tabId !== 'number') return false;
    const action = isTabAction(message.action) ? message.action : TOGGLE;
    void chrome.tabs.get(message.tabId).then((tab) => activateTab(tab, null, action));
    return false;
  });
}

/** Chrome: asks for local files inside the gesture when the tab is a local PDF (before any await). */
function localAccessInGesture(tab: chrome.tabs.Tab | undefined): Promise<boolean | null> | null {
  return __BROWSER__ === 'chrome' ? requestLocalPdfAccess(tab?.url) : null;
}

chrome.action.onClicked.addListener((tab) => {
  void activateTab(tab, localAccessInGesture(tab)).catch(() => {
    // Tab closed between the click and the injection; nothing useful to do.
  });
});

menusApi().onClicked.addListener((info, tab) => {
  const request = readFromHereRequest(info);
  if (request === null || tab === undefined) return;
  // A menu click is a user gesture too: same synchronous local-files request as the button.
  void activateTab(tab, localAccessInGesture(tab), { action: 'readFromHere', request }).catch(() => {
    // Tab closed between the click and the injection.
  });
});

chrome.commands.onCommand.addListener((command, tab) => {
  if (command !== 'toggle-reading') return;
  // The listener's own tab argument keeps the request inside the gesture (querying for the tab
  // first would need an await). The tab to read is still looked up as before.
  const localAccess = localAccessInGesture(tab);
  void (async () => {
    const [target] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    // The answer only applies to the tab it was asked for (focus can move before the query).
    if (target !== undefined) await activateTab(target, target.id === tab?.id ? localAccess : null);
  })().catch(() => {
    // Same as above: the tab may have gone away mid-flight.
  });
});

// --- content → offscreen relay ------------------------------------------------------------------

async function forwardCommand(tabId: number, command: ContentCommand): Promise<void> {
  if (command.type === 'stop') {
    await forgetSession(command.sessionId, tabId);
    // The content script is tearing down; clear the state badge even if its port is still open.
    await updateBadge(tabId, 'idle');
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

/** Stops the tab's session when the tab (or its port) disappears: ER-7, within 200 ms. */
async function onTabGone(tabId: number): Promise<void> {
  const sessionId = await getTabSession(tabId);
  await forgetTab(tabId);
  await clearRestrictedReason(tabId);
  try {
    await chrome.action.setBadgeText({ tabId, text: '' });
  } catch {
    // The tab is already gone.
  }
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

/**
 * A reload or navigation destroys the page under the session. `tabs.onUpdated` is the only signal
 * available without the `webNavigation` permission (which the manifest deliberately omits).
 */
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status !== 'loading') return;
  void onTabGone(tabId);
});

// --- offscreen → content relay ------------------------------------------------------------------

async function relayEvent(event: OffscreenEvent): Promise<void> {
  const tabId = await getSessionTab(event.sessionId);
  if (tabId === null) return;

  if (event.type === 'state') await updateBadge(tabId, event.state);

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

// --- settings bridge (offscreen has no chrome.storage) -------------------------------------------

async function handleSettings(request: SettingsRequest): Promise<SettingsResponse> {
  try {
    if (request.op === 'get') {
      const [sync, local] = await Promise.all([getSyncSettings(), getLocalSettings()]);
      return { channel: SETTINGS_CHANNEL, ok: true, sync, local };
    }
    // setLocalSettings merges and normalizes, so a malformed field can never be stored.
    const local = await setLocalSettings(request.local);
    return { channel: SETTINGS_CHANNEL, ok: true, sync: await getSyncSettings(), local };
  } catch (error) {
    return {
      channel: SETTINGS_CHANNEL,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

// --- options → offscreen control ----------------------------------------------------------------

async function handleControl(request: ControlRequest): Promise<ControlResponse> {
  try {
    if (request.action === 'closeOffscreen') {
      await closeOffscreenDocument();
      return { ok: true };
    }
    const response = await sendToOffscreen({
      channel: CONTROL_CHANNEL,
      action: request.action,
      ...(request.variant === undefined ? {} : { variant: request.variant }),
      ...(request.lang === undefined ? {} : { lang: request.lang }),
      ...(request.voice === undefined ? {} : { voice: request.voice }),
      relayed: true,
    });
    if (isControlResponse(response)) return response;
    return { ok: false, error: 'The playback document did not answer' };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

// --- message routing ---------------------------------------------------------------------------

chrome.runtime.onMessage.addListener(
  (raw: unknown, _sender: chrome.runtime.MessageSender, sendResponse: (response: unknown) => void) => {
    if (typeof raw === 'object' && raw !== null && (raw as { channel?: unknown }).channel === OPEN_OPTIONS_CHANNEL) {
      void chrome.runtime.openOptionsPage().catch(() => {});
      return false;
    }
    if (isContentEventEnvelope(raw)) {
      void relayEvent(raw.event);
      return false;
    }
    if (isControlRequest(raw)) {
      // The relayed copy is addressed to the offscreen document (a sender never receives its own
      // message); answering it here would run the request twice.
      if (raw.relayed === true) return false;
      void handleControl(raw).then(sendResponse);
      return true;
    }
    if (isSettingsRequest(raw)) {
      void handleSettings(raw).then(sendResponse);
      return true;
    }
    return false;
  },
);
