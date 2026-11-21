/**
 * Content-script entry point.
 *
 * Injected by the service worker on every action click / shortcut. The first injection starts
 * reading immediately; later injections call the installed `handleAction`, which toggles the live
 * session (UI-1). All page work lives in `Session`; this file only loads settings, creates the
 * transport and keeps the singleton installed across SPA navigations.
 */

import { isOffscreenEvent } from '../shared/messages';
import { getLocalSettings, getSyncSettings } from '../shared/settings';
import { Session } from './session';
import { createContentTransport } from './transport';

const GLOBAL_KEY = '__kokoroReadAloud';

interface InjectedApi {
  /** Called when the action/shortcut injects the script into an already-initialized tab. */
  handleAction(): void;
}

declare global {
  interface Window {
    __kokoroReadAloud?: InjectedApi;
  }
}

let session: Session | null = null;
let starting: Promise<void> | null = null;

async function startSession(): Promise<void> {
  if (starting !== null) return starting;
  starting = (async () => {
    const [sync, local] = await Promise.all([getSyncSettings(), getLocalSettings()]);
    const created: Session = new Session({
      document,
      window,
      settings: { sync, local },
      transport: createContentTransport(),
      onTeardown: () => {
        // A later action click starts a fresh Session against the new page state.
        if (session === created) session = null;
      },
    });
    session = created;
    created.start();
  })().finally(() => {
    starting = null;
  });
  return starting;
}

function handleAction(): void {
  if (session !== null && session.isActive()) {
    session.toggle();
    return;
  }
  void startSession();
}

function install(): void {
  window[GLOBAL_KEY] = { handleAction };

  // Fallback delivery path for controller events when the per-tab port is gone (service-worker
  // restart). The primary path is the transport's port.
  chrome.runtime.onMessage.addListener((raw: unknown) => {
    if (session !== null && isOffscreenEvent(raw)) session.handleEvent(raw);
    return false;
  });

  void startSession();
}

const existing = window[GLOBAL_KEY];
if (existing !== undefined) {
  // Injected twice (action click / shortcut): toggle instead of duplicating listeners.
  existing.handleAction();
} else {
  install();
}
