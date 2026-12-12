/**
 * Onboarding (3 steps), opened once after install: what it does and the privacy promise; the system
 * check plus the one-click model download; how to use it, with the optional Chrome permission for
 * PDFs from websites. Nothing downloads and nothing is requested before a click.
 */

import { PRODUCT_NAME } from '../shared/brand';
import { openIssue } from '../ui/report';
import { mountModelsPanel } from '../ui/models-panel';
import { mountPdfSitesOffer } from '../ui/pdf-sites';
import { toggleShortcut } from '../ui/shortcuts';
import { mountSystemPanel } from '../ui/system-panel';

function byId<T extends HTMLElement = HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

let toastTimer: ReturnType<typeof setTimeout> | null = null;

function announce(text: string, kind: 'info' | 'error' = 'info'): void {
  const status = byId('status');
  if (status === null) return;
  status.textContent = text;
  status.dataset['kind'] = kind;
  status.dataset['visible'] = 'true';
  if (toastTimer !== null) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    status.dataset['visible'] = 'false';
  }, kind === 'error' ? 8_000 : 4_000);
}

function show(step: number): void {
  for (const section of document.querySelectorAll<HTMLElement>('[data-step]')) {
    section.hidden = section.dataset['step'] !== String(step);
  }
  for (const tab of document.querySelectorAll<HTMLElement>('[data-step-tab]')) {
    if (tab.dataset['stepTab'] === String(step)) tab.setAttribute('aria-current', 'step');
    else tab.removeAttribute('aria-current');
  }
  const heading = document.querySelector<HTMLElement>(`[data-step="${step}"] h2`);
  heading?.setAttribute('tabindex', '-1');
  heading?.focus();
}

function main(): void {
  for (const node of document.querySelectorAll('[data-role="product-name"]')) node.textContent = PRODUCT_NAME;
  document.title = `Welcome to ${PRODUCT_NAME}`;

  for (const button of document.querySelectorAll<HTMLElement>('[data-go]')) {
    button.addEventListener('click', () => show(Number(button.dataset['go'])));
  }

  const systemRoot = byId('system-panel');
  const modelsRoot = byId('models-panel');
  const system = systemRoot === null ? null : mountSystemPanel(systemRoot, { announce });
  void system?.refresh();
  const next = byId<HTMLButtonElement>('step2-next');
  const skipHint = byId('skip-hint');
  const models =
    modelsRoot === null
      ? null
      : mountModelsPanel(modelsRoot, {
          compact: true,
          announce,
          onReport: () => openIssue('bug'),
          onChange: (selectedInstalled, anyInstalled) => {
            // One filled button per step: Download while no model is installed (Skip is secondary),
            // then Next once the selected (or any) model is.
            const installed = selectedInstalled || anyInstalled;
            if (next !== null) {
              next.textContent = installed ? 'Next' : 'Skip for now';
              next.classList.toggle('quiet', !installed);
              next.classList.toggle('primary', installed);
            }
            if (skipHint !== null) skipHint.hidden = installed;
          },
        });
  void models?.refresh();

  // Chrome leaves the shortcut unbound when another extension already uses the key, so the page
  // names a key only once the browser confirms it is bound (welcome.html hides the hint).
  void toggleShortcut()
    .then((shortcut) => {
      const hint = byId('shortcut-hint');
      const key = byId('shortcut');
      if (shortcut === null || hint === null || key === null) return;
      key.textContent = shortcut;
      hint.hidden = false;
    })
    .catch(() => {});

  // Chrome: optional permission for PDFs from any site (Firefox asks per site in the reader).
  const pdfSites = byId('pdf-sites');
  if (__BROWSER__ === 'chrome' && pdfSites !== null) {
    void mountPdfSitesOffer(pdfSites, {
      contains: (origins) => chrome.permissions.contains({ origins }),
      request: (origins) => chrome.permissions.request({ origins }),
    }).refresh();
  }

  byId('open-settings')?.addEventListener('click', (event) => {
    event.preventDefault();
    void chrome.runtime.openOptionsPage();
  });
  byId('done')?.addEventListener('click', () => {
    void chrome.tabs.getCurrent().then((tab) => {
      if (tab?.id !== undefined) void chrome.tabs.remove(tab.id);
      else window.close();
    });
  });
}

main();
