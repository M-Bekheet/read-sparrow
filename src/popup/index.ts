/**
 * Popup — shown only for restricted tabs, because the background sets it with
 * `chrome.action.setPopup` right before opening it. It explains why the page cannot be read and
 * recovers if the tab has navigated somewhere readable since the popup was set.
 */

import { classifyPageUrl } from '../shared/restricted';
import { clearRestrictedReason, getRestrictedReason } from '../shared/session-store';

const DEFAULT_MESSAGE = "Chrome doesn't allow extensions to read this page.";

function setText(id: string, text: string): void {
  const element = document.getElementById(id);
  if (element !== null) element.textContent = text;
}

function showHint(text: string): void {
  const hint = document.getElementById('hint');
  if (hint !== null) hint.textContent = text;
}

async function main(): Promise<void> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const tabId = tab?.id;
  const access = classifyPageUrl(tab?.url);

  if (tabId !== undefined && tab?.url !== undefined && !access.restricted) {
    // The dynamically-set popup is stale (the tab navigated). Clear it for the next click.
    await clearRestrictedReason(tabId);
    try {
      await chrome.action.setPopup({ tabId, popup: '' });
    } catch {
      // The tab closed while the popup was opening.
    }
    setText('reason', 'This page can be read.');
    showHint('Click the toolbar icon again to start listening.');
    return;
  }

  const stored = tabId === undefined ? null : await getRestrictedReason(tabId);
  setText('reason', stored ?? access.message ?? DEFAULT_MESSAGE);
  showHint('Open a normal web page, then click the icon to read it aloud.');

  if (tabId !== undefined) {
    // One-shot popup: clear the tab override so the next click runs onClicked again and re-checks
    // the current URL instead of reopening a stale explanation.
    try {
      await chrome.action.setPopup({ tabId, popup: '' });
    } catch {
      // The tab closed while the popup was opening.
    }
  }
}

for (const [id, hash] of [['open-settings', ''], ['open-feedback', '#feedback']] as const) {
  document.getElementById(id)?.addEventListener('click', (event) => {
    event.preventDefault();
    void chrome.tabs.create({ url: chrome.runtime.getURL(`options.html${hash}`) });
  });
}

void main().catch(() => {
  setText('reason', DEFAULT_MESSAGE);
});
