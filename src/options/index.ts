/**
 * Options page: reading preferences (applied live through chrome.storage.onChanged), the voice
 * model manager, the system check, shortcuts, feedback links and about/privacy.
 *
 * Model and system requests go through the control channel to the service worker, which relays
 * them to the offscreen document that owns the engine worker. Preferences are written straight
 * to chrome.storage (options pages have it).
 */

import { selectableVoices, curatedVoices, type Lang } from '../shared/languages';
import { COFFEE_URL, PORTFOLIO_URL, PRIVACY_URL, PRODUCT_NAME, REPO_URL } from '../shared/brand';
import {
  CONTACT_REASONS,
  browserVersion,
  contactUrl,
  issueUrl,
  type ContactReason,
} from '../shared/feedback';
import {
  DEFAULT_SYNC_SETTINGS,
  clampSpeed,
  getLocalSettings,
  getSyncSettings,
  isHighlightStyle,
  isLangOverride,
  setLocalSettings,
  setSyncSettings,
  type IdleUnloadMinutes,
} from '../shared/settings';
import { backendLabel } from '../shared/system-check';
import { requestControl } from '../ui/control-client';
import { el, openTab } from '../ui/dom';
import { mountModelsPanel } from '../ui/models-panel';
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

// --- reading ---------------------------------------------------------------------------------

function fillVoiceSelect(select: HTMLSelectElement, lang: Lang): void {
  const curated = new Set(curatedVoices(lang).map((voice) => voice.id));
  const main = el('optgroup', { label: 'Recommended' });
  const more = el('optgroup', { label: 'More voices' });
  for (const voice of selectableVoices(lang)) {
    const accent = voice.accent === 'GB' ? 'British' : voice.accent === 'US' ? 'American' : 'Spain';
    const option = el('option', { value: voice.id, text: `${voice.label} (${voice.gender}, ${accent})` });
    (curated.has(voice.id) ? main : more).append(option);
  }
  select.replaceChildren(main, ...(more.children.length > 0 ? [more] : []));
}

async function renderReading(): Promise<void> {
  const [sync, local] = await Promise.all([getSyncSettings(), getLocalSettings()]);
  const lang = byId<HTMLSelectElement>('lang');
  if (lang !== null) lang.value = sync.langOverride;
  for (const code of ['en', 'es'] as const) {
    const select = byId<HTMLSelectElement>(`voice-${code}`);
    if (select !== null) select.value = sync.voiceByLang[code];
  }
  const voiceLabel = (code: Lang): string =>
    selectableVoices(code).find((voice) => voice.id === sync.voiceByLang[code])?.label ?? sync.voiceByLang[code];
  const voices = byId('voices');
  if (voices !== null) {
    voices.textContent = `Reading English with ${voiceLabel('en')} and Spanish with ${voiceLabel('es')}. You can also switch voices in the player.`;
  }
  const speed = byId<HTMLInputElement>('speed');
  if (speed !== null) speed.value = String(clampSpeed(sync.speed));
  renderSpeedValue(sync.speed);
  for (const input of document.querySelectorAll<HTMLInputElement>('input[name="highlight"]')) {
    input.checked = input.value === sync.highlight;
  }
  const autoscroll = byId<HTMLInputElement>('autoscroll');
  if (autoscroll !== null) autoscroll.checked = sync.autoScroll;
  const idle = byId<HTMLSelectElement>('idle');
  if (idle !== null) idle.value = String(local.idleUnloadMin);
}

function renderSpeedValue(value: number): void {
  const output = byId('speed-value');
  if (output !== null) output.textContent = `${clampSpeed(value).toFixed(1)}×`;
}

function wireReading(): void {
  for (const code of ['en', 'es'] as const) {
    const select = byId<HTMLSelectElement>(`voice-${code}`);
    if (select === null) continue;
    fillVoiceSelect(select, code);
    select.addEventListener('change', () => {
      void (async () => {
        const sync = await getSyncSettings();
        await setSyncSettings({ voiceByLang: { ...sync.voiceByLang, [code]: select.value } });
        await renderReading();
        announce('Voice saved.');
      })();
    });
  }
  byId<HTMLSelectElement>('lang')?.addEventListener('change', (event) => {
    const value = (event.target as HTMLSelectElement).value;
    if (isLangOverride(value)) void setSyncSettings({ langOverride: value }).then(() => announce('Language saved.'));
  });
  const speed = byId<HTMLInputElement>('speed');
  speed?.addEventListener('input', () => renderSpeedValue(Number(speed.value)));
  speed?.addEventListener('change', () => {
    void setSyncSettings({ speed: clampSpeed(Number(speed.value)) }).then(() => announce('Speed saved.'));
  });
  for (const input of document.querySelectorAll<HTMLInputElement>('input[name="highlight"]')) {
    input.addEventListener('change', () => {
      if (input.checked && isHighlightStyle(input.value)) {
        void setSyncSettings({ highlight: input.value }).then(() => announce('Highlight saved.'));
      }
    });
  }
  byId<HTMLInputElement>('autoscroll')?.addEventListener('change', (event) => {
    const checked = (event.target as HTMLInputElement).checked;
    void setSyncSettings({ autoScroll: checked }).then(() => announce(checked ? 'Auto-scroll on.' : 'Auto-scroll off.'));
  });
  byId('reset-position')?.addEventListener('click', () => {
    void setLocalSettings({ playerPosition: null }).then(() => announce('The player will open at the top of the page.'));
  });
  byId<HTMLSelectElement>('idle')?.addEventListener('change', (event) => {
    const minutes = Number((event.target as HTMLSelectElement).value) as IdleUnloadMinutes;
    void setLocalSettings({ idleUnloadMin: minutes }).then(() =>
      announce(minutes === 0 ? 'The model stays loaded.' : `The model unloads after ${minutes} min without playback.`),
    );
  });
}

// --- shortcuts -----------------------------------------------------------------------------------

async function renderShortcuts(): Promise<void> {
  try {
    const commands = await chrome.commands.getAll();
    const toggle = commands.find((command) => command.name === 'toggle-reading');
    const target = byId('shortcut-toggle');
    if (target !== null) target.textContent = toggle?.shortcut ? toggle.shortcut : 'Not set';
  } catch {
    // Keep the manifest default text.
  }
  byId('edit-shortcuts')?.addEventListener('click', () => openTab('chrome://extensions/shortcuts'));
}

// --- feedback ------------------------------------------------------------------------------------

async function diagnostics(): Promise<{ version: string; browser: string; backend: string }> {
  const version = chrome.runtime.getManifest().version;
  const browser = browserVersion(navigator as Navigator & { userAgentData?: { brands?: { brand: string; version: string }[] } });
  const response = await requestControl('systemInfo');
  const backend =
    response.ok && 'system' in response
      ? `${backendLabel(response.system)}, ${response.system.plan.variant}`
      : 'unknown';
  return { version, browser, backend };
}

function wireFeedback(): void {
  const reason = byId<HTMLSelectElement>('contact-reason');
  if (reason !== null) {
    reason.replaceChildren(...CONTACT_REASONS.map((entry) => el('option', { value: entry.value, text: entry.label })));
  }
  byId('report-bug')?.addEventListener('click', () => {
    void diagnostics().then((info) => openTab(issueUrl(info, 'bug')));
  });
  byId('request-feature')?.addEventListener('click', () => {
    void diagnostics().then((info) => openTab(issueUrl(info, 'feature')));
  });
  byId('contact')?.addEventListener('click', () => {
    openTab(contactUrl((reason?.value ?? 'feedback') as ContactReason));
  });
  // Keep the hrefs in sync with the single source of truth for links.
  byId<HTMLAnchorElement>('work-with-me')?.setAttribute('href', PORTFOLIO_URL);
  byId<HTMLAnchorElement>('coffee')?.setAttribute('href', COFFEE_URL);
  byId<HTMLAnchorElement>('privacy-link')?.setAttribute('href', PRIVACY_URL);
  byId<HTMLAnchorElement>('source-link')?.setAttribute('href', REPO_URL);
}

// --- about / data --------------------------------------------------------------------------------

function wireData(refreshModels: () => Promise<void>): void {
  const version = byId('version');
  if (version !== null) version.textContent = chrome.runtime.getManifest().version;
  for (const node of document.querySelectorAll('[data-role="product-name"]')) node.textContent = PRODUCT_NAME;

  let confirmClear = false;
  const clear = byId<HTMLButtonElement>('clear-model');
  clear?.addEventListener('click', () => {
    void (async () => {
      if (!confirmClear) {
        confirmClear = true;
        clear.textContent = 'Click again to delete the model and voices';
        setTimeout(() => {
          confirmClear = false;
          clear.textContent = 'Delete all downloaded data';
        }, 4_000);
        return;
      }
      confirmClear = false;
      clear.textContent = 'Delete all downloaded data';
      clear.disabled = true;
      announce('Deleting the downloaded model…');
      const response = await requestControl('clearModel', { timeoutMs: 60_000 });
      clear.disabled = false;
      if (!response.ok) {
        announce(response.error, 'error');
        return;
      }
      await setLocalSettings({ modelDownloaded: false });
      announce('Downloaded model cleared. It downloads again when you next start reading.');
      await refreshModels();
    })();
  });

  byId('reset')?.addEventListener('click', () => {
    void (async () => {
      await Promise.all([
        setSyncSettings({ ...DEFAULT_SYNC_SETTINGS, voiceByLang: { ...DEFAULT_SYNC_SETTINGS.voiceByLang } }),
        setLocalSettings({ backend: 'auto', modelVariant: 'auto', gpuFailed: false, playerPosition: null, idleUnloadMin: 5 }),
      ]);
      announce('Preferences reset. The downloaded model was kept.');
      await renderReading();
      await refreshModels();
    })();
  });
}

function main(): void {
  wireReading();
  wireFeedback();
  void renderReading();
  void renderShortcuts();

  const systemRoot = byId('system-panel');
  const modelsRoot = byId('models-panel');
  const system = systemRoot === null ? null : mountSystemPanel(systemRoot, { advanced: true, announce, onPlanChange: () => void refreshModels() });
  const models =
    modelsRoot === null
      ? null
      : mountModelsPanel(modelsRoot, {
          announce,
          recommended: async () => (await system?.refresh())?.plan.device ?? null,
        });

  async function refreshModels(): Promise<void> {
    await models?.refresh();
  }

  wireData(refreshModels);
  void refreshModels();

  // Another tab (or the player) changed a preference: show it.
  chrome.storage.onChanged.addListener((_changes, area) => {
    if (area === 'sync') void renderReading();
  });
}

main();
