/**
 * The "Voice model" panel, shared by the options page and onboarding: what is on disk, and the
 * download with progress, cancel, resume and retry. Rendering follows the pure download state
 * machine in src/shared/download-state.ts; the work happens in the engine worker.
 *
 * There is one model pack (Kitten TTS 2 nano, English + Spanish), so there is nothing to choose.
 */

import { MODEL_VARIANT, modelBytes, type ModelVariant } from '../engine/download';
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
  /** Opens the prefilled bug report (the page knows how to collect its diagnostics). */
  onReport?: () => void;
}

export interface ModelsPanel {
  refresh(): Promise<void>;
  startDownload(): void;
  isInstalled(): boolean;
  destroy(): void;
}

export function mountModelsPanel(root: HTMLElement, options: ModelsPanelOptions = {}): ModelsPanel {
  let inventory: ModelInventory | null = null;
  /** False until the first inventory answer (or failure): the panel shows "Checking…" until then. */
  let known = false;
  let download: DownloadState = INITIAL_DOWNLOAD_STATE;
  let lastInstalled: boolean | null = null;
  let tableKey = '';
  const announce = options.announce ?? (() => {});

  const table = el('div', { class: 'variant-list', role: 'list' });
  const progress = el('div', { class: 'progress', hidden: true }, el('div', { class: 'progress-fill' }));
  progress.setAttribute('role', 'progressbar');
  progress.setAttribute('aria-label', 'Voice model download progress');
  progress.setAttribute('aria-valuemin', '0');
  progress.setAttribute('aria-valuemax', '100');
  // Live only outside a running download: progress is in the progress bar's value, and a polite
  // region rewritten ten times a second would keep a screen reader talking.
  const statusText = el('p', { class: 'download-status', 'aria-live': 'polite' });
  const primary = el('button', { type: 'button', class: 'button primary', 'data-role': 'download-primary' });
  const secondary = el('button', { type: 'button', class: 'button quiet', 'data-role': 'download-secondary' });
  const report = el('button', { type: 'button', class: 'button quiet', 'data-role': 'download-report', text: 'Report a problem', hidden: true });
  const downloadBox = el(
    'div',
    { class: 'download-box' },
    statusText,
    progress,
    el('div', { class: 'row-actions' }, primary, secondary, report),
  );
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

  /**
   * What a download fetches now: the pinned sizes of the files not on disk yet (the worker's
   * inventory), else the whole pack.
   */
  function bytesOf(variant: ModelVariant): number {
    const entry = inventory?.variants.find((candidate) => candidate.variant === variant);
    return entry === undefined ? modelBytes(variant) : Math.max(0, entry.bytes - entry.onDisk);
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
  report.addEventListener('click', () => options.onReport?.());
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
          ...(event.backup === true ? { backup: true } : {}),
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
        return 'Try again';
      default:
        return '';
    }
  }

  function render(): void {
    if (!known) {
      setText(statusText, 'Checking the voice model…');
      primary.hidden = false;
      primary.disabled = true;
      primary.dataset['action'] = '';
      setText(primary, actionLabel('download', MODEL_VARIANT));
      secondary.hidden = true;
      progress.hidden = true;
      return;
    }
    primary.disabled = false;
    const focus: DownloadState =
      download.kind === 'absent' || download.kind === 'installed'
        ? installed()
          ? { kind: 'installed' }
          : { kind: 'absent' }
        : download;
    const view = describeDownload(focus);
    const focusVariant = 'variant' in focus ? focus.variant : MODEL_VARIANT;
    const live = focus.kind === 'downloading' ? 'off' : 'polite';
    if (statusText.getAttribute('aria-live') !== live) statusText.setAttribute('aria-live', live);
    setText(
      statusText,
      focus.kind === 'installed'
        ? 'The voice model is installed. Reading works offline.'
        : focus.kind === 'absent'
          ? `The voice (${megabytes(bytesOf(MODEL_VARIANT))}, English and Spanish) is not downloaded yet. It's a one-time download; after that, reading works offline.`
          : view.text,
    );
    downloadBox.dataset['tone'] = view.tone;
    progress.hidden = view.fraction === null;
    const fraction = view.fraction ?? 0;
    // transform, not width: the bar animates on the compositor without laying the page out again.
    (progress.firstElementChild as HTMLElement).style.transform = `scaleX(${fraction})`;
    const percent = String(Math.floor(fraction * 100));
    if (progress.getAttribute('aria-valuenow') !== percent) progress.setAttribute('aria-valuenow', percent);
    primary.hidden = view.primary === null;
    primary.dataset['action'] = view.primary ?? '';
    setText(primary, actionLabel(view.primary, focusVariant));
    secondary.hidden = view.secondary === null;
    secondary.dataset['action'] = view.secondary ?? '';
    setText(secondary, actionLabel(view.secondary, focusVariant));
    report.hidden = !view.report;

    renderTable();
    const nowInstalled = installed();
    if (nowInstalled !== lastInstalled) {
      lastInstalled = nowInstalled;
      options.onChange?.(nowInstalled);
    }
  }

  function renderTable(): void {
    if (options.compact === true || inventory === null) return;
    // Progress events re-render the panel; rebuilding the rows each time would recreate the
    // buttons under the pointer (hover and focus flicker). Rebuild only when a row changes.
    const busy = download.kind === 'downloading' || download.kind === 'checking';
    const key = JSON.stringify([inventory.variants, inventory.revision, busy, confirmDelete]);
    if (key === tableKey) return;
    tableKey = key;
    table.replaceChildren(
      ...inventory.variants.map((entry) => {
        const variant = entry.variant;
        const cached = entry.cached;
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
          const remove = el('button', { type: 'button', class: 'button quiet danger', text: confirmDelete === variant ? 'Click again to delete' : 'Delete', 'data-variant-action': `delete-${variant}` });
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
    voices.textContent = '14 natural voices: 10 US English, 4 Spanish.';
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
    known = true;
    if (isModelInventoryResult(response)) {
      // Until the model picker exists (Task 5b) the panel manages the default (nano) pack only.
      inventory = {
        ...response.inventory,
        variants: response.inventory.variants.filter((entry) => entry.variant === MODEL_VARIANT),
      };
      apply({ type: 'inventory', installed: installed(), active: inventory.activeDownload });
      const anyInstalled = inventory.variants.some((entry) => entry.cached);
      if (anyInstalled !== local.modelDownloaded) await setLocalSettings({ modelDownloaded: anyInstalled });
    } else if (!response.ok) {
      announce(response.error, 'error');
      render();
    }
  }

  render();

  return {
    refresh,
    startDownload: () => void startDownload(),
    isInstalled: () => installed(),
    destroy: off,
  };
}

/** Writes text only when it changed (no needless text-node churn on every progress event). */
function setText(node: HTMLElement, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}
