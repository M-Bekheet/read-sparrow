/**
 * The "Voice model" panel, shared by the options page and onboarding: what is on disk, and the
 * download with progress, cancel, resume and retry. Rendering follows the pure download state
 * machine in src/shared/download-state.ts; the work happens in the engine worker.
 *
 * There is one model pack (Kitten TTS 2 nano, English + Spanish), so there is nothing to choose.
 */

import { MODEL_VARIANT, type ModelVariant } from '../engine/download';
import { isModelInventoryResult, type ModelDownloadEvent, type ModelInventory } from '../shared/control';
import {
  INITIAL_DOWNLOAD_STATE,
  describeDownload,
  reduceDownload,
  type DownloadAction,
  type DownloadEvent,
  type DownloadState,
} from '../shared/download-state';
import { getLocalSettings, setLocalSettings } from '../shared/settings';
import { availableBytes, onModelDownload, requestControl } from './control-client';
import { el, megabytes } from './dom';

export interface ModelsPanelOptions {
  /** Onboarding shows only the download, not the inventory row. */
  compact?: boolean;
  onChange?: (installed: boolean) => void;
  announce?: (text: string, kind?: 'info' | 'error') => void;
}

export interface ModelsPanel {
  refresh(): Promise<void>;
  startDownload(): void;
  isInstalled(): boolean;
  destroy(): void;
}

export function mountModelsPanel(root: HTMLElement, options: ModelsPanelOptions = {}): ModelsPanel {
  let inventory: ModelInventory | null = null;
  let download: DownloadState = INITIAL_DOWNLOAD_STATE;
  const announce = options.announce ?? (() => {});

  const table = el('div', { class: 'variant-list', role: 'list' });
  const progress = el('div', { class: 'progress', hidden: true }, el('div', { class: 'progress-fill' }));
  progress.setAttribute('role', 'progressbar');
  progress.setAttribute('aria-label', 'Voice model download progress');
  progress.setAttribute('aria-valuemin', '0');
  progress.setAttribute('aria-valuemax', '100');
  const statusText = el('p', { class: 'download-status', 'aria-live': 'polite' });
  const primary = el('button', { type: 'button', class: 'button primary', 'data-role': 'download-primary' });
  const secondary = el('button', { type: 'button', class: 'button quiet', 'data-role': 'download-secondary' });
  const downloadBox = el('div', { class: 'download-box' }, statusText, progress, el('div', { class: 'row-actions' }, primary, secondary));
  const voices = el('p', { class: 'hint', 'data-role': 'voices' });
  const revision = el('p', { class: 'hint', 'data-role': 'revision' });

  root.append(downloadBox);
  if (options.compact !== true) root.append(table, voices, revision);

  function apply(event: DownloadEvent): void {
    download = reduceDownload(download, event);
    render();
  }

  function installed(variant: ModelVariant = MODEL_VARIANT): boolean {
    return inventory?.variants.find((entry) => entry.variant === variant)?.cached === true;
  }

  function bytesOf(variant: ModelVariant): number {
    return inventory?.variants.find((entry) => entry.variant === variant)?.bytes ?? 0;
  }

  async function startDownload(variant: ModelVariant = MODEL_VARIANT): Promise<void> {
    apply({ type: 'start', variant });
    if (download.kind !== 'checking') return;
    apply({ type: 'space', neededBytes: bytesOf(variant), availableBytes: await availableBytes() });
    // `apply` reassigned `download`; re-read it without the narrowing from the check above.
    if ((download as DownloadState).kind === 'downloading') await sendDownload(variant);
  }

  async function sendDownload(variant: ModelVariant): Promise<void> {
    const response = await requestControl('downloadModel', { variant });
    if (!response.ok) apply({ type: 'failed', code: 'unknown', message: response.error });
  }

  async function act(action: DownloadAction): Promise<void> {
    const variant = 'variant' in download ? download.variant : MODEL_VARIANT;
    switch (action) {
      case 'download':
      case 'resume':
      case 'retry':
        await startDownload(variant);
        break;
      case 'proceed':
        apply({ type: 'proceed' });
        await sendDownload(variant);
        break;
      case 'cancel':
        if (download.kind === 'lowSpace') apply({ type: 'cancelled' });
        else await requestControl('cancelDownload');
        break;
      default:
        break;
    }
  }

  primary.addEventListener('click', () => void act(primary.dataset['action'] as DownloadAction));
  secondary.addEventListener('click', () => void act(secondary.dataset['action'] as DownloadAction));

  const off = onModelDownload((event: ModelDownloadEvent) => {
    switch (event.phase) {
      case 'downloading':
        apply({
          type: 'progress',
          variant: event.variant,
          loaded: event.loaded,
          total: event.total,
          ...(event.bytesPerSecond === undefined ? {} : { bytesPerSecond: event.bytesPerSecond }),
        });
        break;
      case 'done':
        apply({ type: 'done' });
        announce('Voice model downloaded.');
        void refresh();
        break;
      case 'cancelled':
        apply({ type: 'cancelled' });
        break;
      case 'error':
        apply({ type: 'failed', code: event.error?.code ?? 'unknown', message: event.error?.message ?? 'Unknown error' });
        break;
    }
  });

  function actionLabel(action: DownloadAction, variant: ModelVariant): string {
    switch (action) {
      case 'download':
        return `Download (${megabytes(bytesOf(variant))})`;
      case 'proceed':
        return 'Download anyway';
      case 'cancel':
        return 'Cancel';
      case 'resume':
        return 'Resume';
      case 'retry':
        return 'Retry';
      default:
        return '';
    }
  }

  function render(): void {
    const focus: DownloadState =
      download.kind === 'absent' || download.kind === 'installed'
        ? installed()
          ? { kind: 'installed' }
          : { kind: 'absent' }
        : download;
    const view = describeDownload(focus);
    const focusVariant = 'variant' in focus ? focus.variant : MODEL_VARIANT;
    statusText.textContent =
      focus.kind === 'installed'
        ? 'The voice model is installed. Reading works offline.'
        : focus.kind === 'absent'
          ? `The voice model (${megabytes(bytesOf(MODEL_VARIANT))}, English and Spanish) is not downloaded yet. It downloads once and stays on this computer.`
          : view.text;
    downloadBox.dataset['tone'] = view.tone;
    progress.hidden = view.fraction === null;
    const percent = Math.round((view.fraction ?? 0) * 100);
    (progress.firstElementChild as HTMLElement).style.width = `${percent}%`;
    progress.setAttribute('aria-valuenow', String(percent));
    primary.hidden = view.primary === null;
    primary.dataset['action'] = view.primary ?? '';
    primary.textContent = actionLabel(view.primary, focusVariant);
    secondary.hidden = view.secondary === null;
    secondary.dataset['action'] = view.secondary ?? '';
    secondary.textContent = actionLabel(view.secondary, focusVariant);

    renderTable();
    options.onChange?.(installed());
  }

  function renderTable(): void {
    if (options.compact === true || inventory === null) return;
    table.replaceChildren(
      ...inventory.variants.map((entry) => {
        const variant = entry.variant;
        const cached = entry.cached;
        const busy = download.kind === 'downloading' || download.kind === 'checking';
        const label = el('span', { class: 'variant-name', text: 'Voice model (English and Spanish)' });
        const state = el('span', {
          class: 'variant-state',
          text: cached
            ? `Installed · ${megabytes(entry.onDisk)} on disk`
            : entry.onDisk > 0
              ? `Partly stored · ${megabytes(entry.onDisk)}`
              : `Not downloaded · ${megabytes(entry.bytes)}`,
        });
        const actions = el('span', { class: 'row-actions' });
        if (cached) {
          const redownload = el('button', { type: 'button', class: 'button quiet', text: 'Redownload', 'data-variant-action': `redownload-${variant}` });
          redownload.disabled = busy;
          redownload.addEventListener('click', () => void redownloadVariant(variant));
          const remove = el('button', { type: 'button', class: 'button quiet danger', text: 'Delete', 'data-variant-action': `delete-${variant}` });
          remove.disabled = busy;
          remove.addEventListener('click', () => void deleteVariant(variant, remove));
          actions.append(redownload, remove);
        } else {
          const get = el('button', { type: 'button', class: 'button quiet', text: 'Download', 'data-variant-action': `download-${variant}` });
          get.disabled = busy;
          get.addEventListener('click', () => void startDownload(variant));
          actions.append(get);
        }
        return el('div', { class: 'variant-row', role: 'listitem' }, el('span', { class: 'variant-text' }, label, state), actions);
      }),
    );
    voices.textContent = 'Includes 10 English and 4 Spanish voices.';
    revision.textContent = `Kitten TTS 2 nano (KittenML, Apache-2.0), revision ${inventory.revision.slice(0, 7)}.`;
  }

  let confirmDelete: ModelVariant | null = null;

  async function deleteVariant(variant: ModelVariant, button: HTMLButtonElement): Promise<void> {
    // Two-step confirmation inside the page (no confirm() dialogs in extension UIs).
    if (confirmDelete !== variant) {
      confirmDelete = variant;
      button.textContent = 'Click again to delete';
      setTimeout(() => {
        if (confirmDelete === variant) {
          confirmDelete = null;
          renderTable();
        }
      }, 4_000);
      return;
    }
    confirmDelete = null;
    button.disabled = true;
    const response = await requestControl('deleteVariant', { variant, timeoutMs: 60_000 });
    if (!response.ok) announce(response.error, 'error');
    else announce('Voice model deleted.');
    download = INITIAL_DOWNLOAD_STATE;
    await refresh();
  }

  async function redownloadVariant(variant: ModelVariant): Promise<void> {
    const response = await requestControl('deleteVariant', { variant, timeoutMs: 60_000 });
    if (!response.ok) {
      announce(response.error, 'error');
      return;
    }
    download = INITIAL_DOWNLOAD_STATE;
    await refresh();
    await startDownload(variant);
  }

  async function refresh(): Promise<void> {
    const [local, response] = await Promise.all([getLocalSettings(), requestControl('modelInventory')]);
    if (isModelInventoryResult(response)) {
      inventory = response.inventory;
      apply({ type: 'inventory', installed: installed(), active: inventory.activeDownload });
      const anyInstalled = inventory.variants.some((entry) => entry.cached);
      if (anyInstalled !== local.modelDownloaded) await setLocalSettings({ modelDownloaded: anyInstalled });
    } else if (!response.ok) {
      announce(response.error, 'error');
      render();
    }
  }

  return {
    refresh,
    startDownload: () => void startDownload(),
    isInstalled: () => installed(),
    destroy: off,
  };
}
