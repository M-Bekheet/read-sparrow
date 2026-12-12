/**
 * Options page: reading preferences (applied live through chrome.storage.onChanged), the voice
 * model manager, the system check, shortcuts, feedback links and about/privacy. Each is its own
 * page in the sidebar; the URL hash (`options.html#models`) picks the page, so links from the
 * popup and the player can open a specific one.
 *
 * Model and system requests go through the control channel to the service worker, which relays
 * them to the offscreen document that owns the engine worker. Preferences are written straight
 * to chrome.storage (options pages have it).
 */

import type { ModelVariant } from '../engine/download';
import { selectableVoices, curatedVoices, type Lang } from '../shared/languages';
import { MODEL_CHOICES } from '../shared/system-check';
import { DONATE_URL, PORTFOLIO_URL, PRIVACY_URL, PRODUCT_NAME, REPO_URL } from '../shared/brand';
import { CONTACT_REASONS, contactUrl, type ContactReason } from '../shared/feedback';
import {
  DEFAULT_SYNC_SETTINGS,
  clampSpeed,
  getLocalSettings,
  getSyncSettings,
  isHighlightStyle,
  isLangOverride,
  resolveVoice,
  setLocalSettings,
  setSyncSettings,
  type IdleUnloadMinutes,
} from '../shared/settings';
import {
  HIGHLIGHT_COLOR_PRESETS,
  highlightColorLabel,
  normalizeHighlightColor,
} from '../shared/highlight-colors';
import {
  LIGHT_BACKGROUND,
  chooseHighlightPalette,
  cssColor,
  parseCssColor,
  schemeForBackground,
} from '../content/highlight/color';
import { requestControl } from '../ui/control-client';
import { el, openTab } from '../ui/dom';
import { openShortcutSettings, toggleShortcut } from '../ui/shortcuts';
import { mountDonateCard } from '../ui/donate';
import { mountModelsPanel } from '../ui/models-panel';
import { openIssue } from '../ui/report';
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

// --- pages ---------------------------------------------------------------------------------------

const PAGES = ['reading', 'models', 'system', 'shortcuts', 'feedback', 'about'] as const;
type Page = (typeof PAGES)[number];

function pageFromHash(hash: string): Page {
  const id = hash.replace(/^#/, '');
  return (PAGES as readonly string[]).includes(id) ? (id as Page) : 'reading';
}

/** Shows one page; `focus` moves keyboard focus to its heading (after a nav click). */
function showPage(page: Page, focus: boolean): void {
  for (const section of document.querySelectorAll<HTMLElement>('[data-page]')) {
    section.hidden = section.dataset['page'] !== page;
  }
  for (const link of document.querySelectorAll<HTMLAnchorElement>('[data-page-link]')) {
    if (link.dataset['pageLink'] === page) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  const heading = byId(`${page}-heading`);
  document.title = `${heading?.textContent ?? 'Settings'} · ${PRODUCT_NAME}`;
  if (focus) heading?.focus();
  window.scrollTo(0, 0);
}

function wirePages(): void {
  showPage(pageFromHash(location.hash), false);
  window.addEventListener('hashchange', () => showPage(pageFromHash(location.hash), true));
}

// --- reading ---------------------------------------------------------------------------------

function fillVoiceSelect(select: HTMLSelectElement, lang: Lang, variant: ModelVariant): void {
  const curated = new Set(curatedVoices(lang, variant).map((voice) => voice.id));
  const main = el('optgroup', { label: 'Recommended' });
  const more = el('optgroup', { label: 'More voices' });
  for (const voice of selectableVoices(lang, variant)) {
    const option = el('option', { value: voice.id, text: `${voice.label} (${voice.description})` });
    (curated.has(voice.id) ? main : more).append(option);
  }
  select.replaceChildren(main, ...(more.children.length > 0 ? [more] : []));
}

async function renderReading(): Promise<void> {
  const [sync, local] = await Promise.all([getSyncSettings(), getLocalSettings()]);
  const lang = byId<HTMLSelectElement>('lang');
  if (lang !== null) lang.value = sync.langOverride;
  const variant = local.modelVariant;
  const voiceFor = (code: Lang): string => resolveVoice(sync, code, variant);
  for (const code of ['en', 'es'] as const) {
    const select = byId<HTMLSelectElement>(`voice-${code}`);
    if (select === null) continue;
    // The lists differ per model (Mini has Diana and other Spanish voices); rebuild on a switch.
    if (select.dataset['variant'] !== variant) {
      fillVoiceSelect(select, code, variant);
      select.dataset['variant'] = variant;
    }
    select.value = voiceFor(code);
  }
  const voiceLabel = (code: Lang): string =>
    selectableVoices(code, variant).find((voice) => voice.id === voiceFor(code))?.label ?? voiceFor(code);
  const voices = byId('voices');
  if (voices !== null) {
    voices.textContent = `${MODEL_CHOICES[variant].name}: reading English with ${voiceLabel('en')} and Spanish with ${voiceLabel('es')}. You can also switch voices in the player.`;
  }
  const speed = byId<HTMLInputElement>('speed');
  if (speed !== null) speed.value = String(clampSpeed(sync.speed));
  renderSpeedValue(sync.speed);
  for (const input of document.querySelectorAll<HTMLInputElement>('input[name="highlight"]')) {
    input.checked = input.value === sync.highlight;
  }
  renderHighlightColor(sync.highlightColor, sync.highlight);
  const autoscroll = byId<HTMLInputElement>('autoscroll');
  if (autoscroll !== null) autoscroll.checked = sync.autoScroll;
  const idle = byId<HTMLSelectElement>('idle');
  if (idle !== null) idle.value = String(local.idleUnloadMin);
}

// --- highlight color ---------------------------------------------------------------------------

function buildSwatches(): void {
  const row = byId('swatch-row');
  const custom = row?.querySelector('.swatch.custom') ?? null;
  if (row === null) return;
  for (const preset of HIGHLIGHT_COLOR_PRESETS) {
    const input = el('input', { type: 'radio', name: 'highlight-color', value: preset.hex });
    input.setAttribute('aria-label', preset.label);
    const label = el('label', { class: 'swatch', title: preset.label });
    label.style.setProperty('--swatch', preset.hex);
    label.append(input);
    row.insertBefore(label, custom);
  }
}

/** Paints the preview with the same palette the highlighter derives for this background. */
function renderPreview(hex: string, style: string): void {
  const preview = byId('highlight-preview');
  if (preview === null) return;
  preview.dataset['style'] = style;
  const background =
    parseCssColor(getComputedStyle(preview).backgroundColor) ?? { ...LIGHT_BACKGROUND, a: 1 };
  const palette = chooseHighlightPalette(background, schemeForBackground(background), parseCssColor(hex));
  preview.style.setProperty('--hl-sentence', cssColor(palette.sentenceFill));
  preview.style.setProperty('--hl-word', cssColor(palette.wordFill));
  preview.style.setProperty('--hl-ink', cssColor(palette.ink));
}

function renderHighlightColor(color: string, style: string): void {
  const hex = normalizeHighlightColor(color);
  let preset = false;
  for (const input of document.querySelectorAll<HTMLInputElement>('input[name="highlight-color"]')) {
    input.checked = input.value === hex;
    preset ||= input.checked;
  }
  const customInput = byId<HTMLInputElement>('highlight-custom');
  if (customInput !== null && !preset) customInput.value = hex;
  const customSwatch = customInput?.closest<HTMLElement>('.swatch.custom');
  if (customSwatch) customSwatch.dataset['selected'] = String(!preset);
  renderPreview(hex, style);
}

function currentHighlightStyle(): string {
  return document.querySelector<HTMLInputElement>('input[name="highlight"]:checked')?.value ?? 'word';
}

function wireHighlightColor(): void {
  buildSwatches();
  const save = (hex: string): void => {
    const color = normalizeHighlightColor(hex);
    renderHighlightColor(color, currentHighlightStyle());
    void setSyncSettings({ highlightColor: color }).then(() =>
      announce(`Highlight color: ${highlightColorLabel(color).toLowerCase()}.`),
    );
  };
  for (const input of document.querySelectorAll<HTMLInputElement>('input[name="highlight-color"]')) {
    input.addEventListener('change', () => {
      if (input.checked) save(input.value);
    });
  }
  const custom = byId<HTMLInputElement>('highlight-custom');
  // Live preview while dragging in the picker; save once the user settles on a color.
  custom?.addEventListener('input', () => renderPreview(custom.value, currentHighlightStyle()));
  custom?.addEventListener('change', () => save(custom.value));
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => void renderReading());
}

function renderSpeedValue(value: number): void {
  const output = byId('speed-value');
  if (output !== null) output.textContent = `${clampSpeed(value).toFixed(1)}×`;
}

/** Bumped by every preview click and stop, so a slower earlier request cannot reset a newer button. */
let previewSeq = 0;

function resetPreviewButtons(): void {
  previewSeq += 1;
  for (const button of document.querySelectorAll<HTMLButtonElement>('button[data-preview-lang]')) {
    button.disabled = false;
    button.textContent = 'Preview';
  }
}

function stopVoicePreview(): void {
  resetPreviewButtons();
  void requestControl('stopPreview');
}

async function previewVoice(code: Lang, select: HTMLSelectElement, button: HTMLButtonElement): Promise<void> {
  // The controller replaces a sample in progress itself; a separate stop could arrive after this request.
  resetPreviewButtons();
  const seq = previewSeq;
  button.disabled = true;
  button.textContent = 'Previewing…';
  try {
    const { modelVariant } = await getLocalSettings();
    const response = await requestControl('previewVoice', {
      lang: code,
      voice: select.value,
      variant: modelVariant,
      timeoutMs: 30_000,
    });
    if (!response.ok && seq === previewSeq) announce(response.error, 'error');
  } finally {
    if (seq === previewSeq) {
      button.disabled = false;
      button.textContent = 'Preview';
    }
  }
}

function wireReading(): void {
  for (const code of ['en', 'es'] as const) {
    const select = byId<HTMLSelectElement>(`voice-${code}`);
    if (select === null) continue;
    document
      .querySelector<HTMLButtonElement>(`button[data-preview-lang="${code}"]`)
      ?.addEventListener('click', (event) => {
        void previewVoice(code, select, event.currentTarget as HTMLButtonElement);
      });
    select.addEventListener('change', () => {
      stopVoicePreview();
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
        byId('highlight-preview')?.setAttribute('data-style', input.value);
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
    const shortcut = await toggleShortcut();
    const target = byId('shortcut-toggle');
    if (target !== null) target.textContent = shortcut ?? 'Not set';
  } catch {
    // Keep "Not set": never name a key the browser has not confirmed.
  }
  byId('edit-shortcuts')?.addEventListener('click', openShortcutSettings);
}

// --- feedback ------------------------------------------------------------------------------------

function wireFeedback(): void {
  const reason = byId<HTMLSelectElement>('contact-reason');
  if (reason !== null) {
    reason.replaceChildren(...CONTACT_REASONS.map((entry) => el('option', { value: entry.value, text: entry.label })));
  }
  byId('report-bug')?.addEventListener('click', () => openIssue('bug'));
  byId('request-feature')?.addEventListener('click', () => openIssue('feature'));
  byId('contact')?.addEventListener('click', () => {
    openTab(contactUrl((reason?.value ?? 'feedback') as ContactReason));
  });
  // Keep the hrefs in sync with the single source of truth for links.
  byId<HTMLAnchorElement>('work-with-me')?.setAttribute('href', PORTFOLIO_URL);
  byId<HTMLAnchorElement>('privacy-link')?.setAttribute('href', PRIVACY_URL);
  byId<HTMLAnchorElement>('source-link')?.setAttribute('href', REPO_URL);
}

/** The donation card, once the user has heard the extension work (src/ui/donate.ts). */
async function wireDonate(): Promise<void> {
  const card = byId('donate');
  const sidebar = document.querySelector('.sidebar');
  const main = byId('main');
  if (card === null || sidebar === null || main === null) return;
  const local = await getLocalSettings().catch(() => null);
  mountDonateCard(card, {
    url: DONATE_URL,
    successfulSessions: local?.successfulSessions ?? 0,
    sidebar,
    main,
    narrow: window.matchMedia('(max-width: 760px)'),
  });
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
        setLocalSettings({ playerPosition: null, idleUnloadMin: 5 }),
      ]);
      announce('Preferences reset. The downloaded model was kept.');
      await renderReading();
      await refreshModels();
    })();
  });
}

function main(): void {
  wirePages();
  wireHighlightColor();
  wireReading();
  wireFeedback();
  void wireDonate();
  void renderReading();
  void renderShortcuts();

  const systemRoot = byId('system-panel');
  const modelsRoot = byId('models-panel');
  const system = systemRoot === null ? null : mountSystemPanel(systemRoot, { announce });
  void system?.refresh();
  const models =
    modelsRoot === null
      ? null
      : mountModelsPanel(modelsRoot, {
          announce,
          onReport: () => openIssue('bug'),
          onVariantChange: (variant) => {
            void renderReading();
            announce(`${MODEL_CHOICES[variant].name} selected.`);
          },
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
  // The model was switched elsewhere (the player's first-run prompt): refresh the voice lists.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && 'modelVariant' in changes) void renderReading();
  });
}

main();
