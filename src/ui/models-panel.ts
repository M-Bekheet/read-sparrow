/**
 * The "Voice model" panel, shared by the options page and onboarding: which model to use, what is
 * on disk, and the download with progress, cancel, resume and retry. Rendering follows the pure
 * download state machine in src/shared/download-state.ts; the work happens in the engine worker.
 *
 * Two model packs can be chosen: Kitten TTS 2 Nano (small, fast) and Mini (larger, higher quality).
 * The choice is `local.modelVariant`; a spec-based recommendation (`recommendModel`) is shown next
 * to it, and onboarding pre-selects it while no model is installed.
 */

import { DEFAULT_MODEL_VARIANT, modelBytes, type ModelVariant } from '../engine/download';
import {
  isModelInventoryResult,
  isSystemInfoResult,
  type ModelDownloadEvent,
  type ModelInventory,
} from '../shared/control';
import {
  INITIAL_DOWNLOAD_STATE,
  describeDownload,
  reduceDownload,
  type DownloadAction,
  type DownloadEvent,
  type DownloadState,
} from '../shared/download-state';
import { getLocalSettings, setLocalSettings } from '../shared/settings';
import { MODEL_CHOICES, recommendModel, type ModelRecommendation } from '../shared/system-check';
import { availableBytes, onModelDownload, requestControl } from './control-client';
import { el, megabytes } from './dom';

export interface ModelsPanelOptions {
  /** Onboarding shows only the choice and the download, not the per-model disk rows. */
  compact?: boolean;
  /** `installed`: the selected model is on disk; `anyInstalled`: at least one model is. */
  onChange?: (installed: boolean, anyInstalled: boolean) => void;
  /** The user picked another model (already saved as `local.modelVariant`). */
  onVariantChange?: (variant: ModelVariant) => void;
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

type InventoryEntry = ModelInventory['variants'][number];

export function mountModelsPanel(root: HTMLElement, options: ModelsPanelOptions = {}): ModelsPanel {
  let inventory: ModelInventory | null = null;
  /** False until the first inventory answer (or failure): the panel shows "Checking…" until then. */
  let known = false;
  let download: DownloadState = INITIAL_DOWNLOAD_STATE;
  let lastChange = '';
  let tableKey = '';
  let selectedVariant: ModelVariant = DEFAULT_MODEL_VARIANT;
  let recommendation: ModelRecommendation | null = null;
  let initialized = false;
  let confirmDelete: ModelVariant | null = null;
  const announce = options.announce ?? (() => {});

  const recommendationHint = el('p', { class: 'hint recommendation', 'data-role': 'recommendation', hidden: true });
  const table = el('div', { class: 'variant-list', role: 'radiogroup', 'aria-label': 'Voice model' });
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
  const revision = el('p', { class: 'hint', 'data-role': 'revision' });

  root.append(recommendationHint, table, downloadBox);
  if (options.compact !== true) root.append(revision);

  function apply(event: DownloadEvent): void {
    download = reduceDownload(download, event);
    render();
  }

  function installed(variant: ModelVariant = selectedVariant): boolean {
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

  /** Makes `variant` the active model: selection, storage, then the page's listener. */
  async function select(variant: ModelVariant): Promise<void> {
    if (variant === selectedVariant) return;
    selectedVariant = variant;
    render();
    await setLocalSettings({ modelVariant: variant });
    options.onVariantChange?.(variant);
  }

  async function startDownload(variant: ModelVariant = selectedVariant): Promise<void> {
    // Downloading a model means the user wants to read with it: it becomes the active one.
    if (variant !== selectedVariant) await select(variant);
    else await setLocalSettings({ modelVariant: variant });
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
    const variant = 'variant' in download ? download.variant : selectedVariant;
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
      setText(primary, actionLabel('download', selectedVariant));
      secondary.hidden = true;
      progress.hidden = true;
      return;
    }
    primary.disabled = false;
    // The box follows a running (or interrupted) download of any model, else the selected one.
    const focus: DownloadState =
      download.kind === 'absent' || download.kind === 'installed'
        ? installed(selectedVariant)
          ? { kind: 'installed' }
          : { kind: 'absent' }
        : download;
    const view = describeDownload(focus);
    const focusVariant = 'variant' in focus ? focus.variant : selectedVariant;
    const live = focus.kind === 'downloading' ? 'off' : 'polite';
    if (statusText.getAttribute('aria-live') !== live) statusText.setAttribute('aria-live', live);
    setText(
      statusText,
      focus.kind === 'installed'
        ? `${MODEL_CHOICES[focusVariant].name} is installed. Reading works offline.`
        : focus.kind === 'absent'
          ? `${MODEL_CHOICES[focusVariant].name} (${megabytes(bytesOf(focusVariant))}, English and Spanish) is not downloaded yet. It's a one-time download; after that, reading works offline.`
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
    const nowInstalled = installed(selectedVariant);
    const anyInstalled = inventory?.variants.some((entry) => entry.cached) === true;
    const changeKey = `${nowInstalled}|${anyInstalled}`;
    if (changeKey !== lastChange) {
      lastChange = changeKey;
      options.onChange?.(nowInstalled, anyInstalled);
    }
  }

  function renderTable(): void {
    setText(recommendationHint, recommendation?.reason ?? '');
    recommendationHint.hidden = recommendation === null;
    if (inventory === null) return;
    // Progress events re-render the panel; rebuilding the rows each time would recreate the
    // buttons under the pointer (hover and focus flicker). Rebuild only when a row changes. The
    // selection is not part of the key: it is synced onto the existing radios, which keeps keyboard
    // focus on the radio the user is arrowing through.
    const busy = download.kind === 'downloading' || download.kind === 'checking';
    const key = JSON.stringify([inventory.variants, busy, confirmDelete, recommendation?.variant ?? null]);
    if (key !== tableKey) {
      tableKey = key;
      table.replaceChildren(...inventory.variants.map((entry) => buildRow(entry, busy)));
      revision.textContent = `${inventory.variants
        .map((entry) => `${MODEL_CHOICES[entry.variant].name} (KittenML, Apache-2.0) revision ${entry.revision.slice(0, 7)}`)
        .join('; ')}.`;
    }
    for (const row of table.querySelectorAll<HTMLElement>('.variant-row')) {
      const picked = row.dataset['variant'] === selectedVariant;
      row.dataset['selected'] = String(picked);
      const radio = row.querySelector<HTMLInputElement>('input[name="model-variant"]');
      if (radio !== null && radio.checked !== picked) radio.checked = picked;
    }
  }

  function buildRow(entry: InventoryEntry, busy: boolean): HTMLElement {
    const variant = entry.variant;
    const choice = MODEL_CHOICES[variant];
    const radio = el('input', { type: 'radio', name: 'model-variant', value: variant });
    radio.addEventListener('change', () => {
      if (radio.checked) void select(variant);
    });
    const title = el(
      'span',
      { class: 'variant-name' },
      choice.name,
      recommendation?.variant === variant && el('span', { class: 'badge', text: 'Recommended' }),
    );
    const text = el('span', { class: 'variant-text' }, title, el('span', { class: 'variant-detail', text: choice.detail }));
    if (options.compact !== true) {
      text.append(
        el('span', {
          class: 'variant-state',
          text: entry.cached
            ? `Installed · ${megabytes(entry.onDisk)} on disk`
            : entry.onDisk > 0
              ? `Partly stored · ${megabytes(entry.onDisk)}`
              : `Not downloaded · ${megabytes(entry.bytes)}`,
        }),
      );
    }
    const row = el('div', { class: 'variant-row', 'data-variant': variant }, el('label', { class: 'variant-pick' }, radio, text));
    if (options.compact === true) return row;

    const actions = el('span', { class: 'row-actions' });
    if (entry.cached) {
      const redownload = el('button', { type: 'button', class: 'button quiet', text: 'Redownload', 'data-variant-action': `redownload-${variant}` });
      redownload.setAttribute('aria-label', `Redownload ${choice.name}`);
      redownload.disabled = busy;
      redownload.addEventListener('click', () => void redownloadVariant(variant));
      const remove = el('button', { type: 'button', class: 'button quiet danger', text: confirmDelete === variant ? 'Click again to delete' : 'Delete', 'data-variant-action': `delete-${variant}` });
      remove.setAttribute('aria-label', `Delete ${choice.name}`);
      remove.disabled = busy;
      remove.addEventListener('click', () => void deleteVariant(variant, remove));
      actions.append(redownload, remove);
    } else {
      const get = el('button', { type: 'button', class: 'button quiet', text: 'Download', 'data-variant-action': `download-${variant}` });
      get.setAttribute('aria-label', `Download ${choice.name}`);
      get.disabled = busy;
      get.addEventListener('click', () => void startDownload(variant));
      actions.append(get);
    }
    row.append(actions);
    return row;
  }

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
    const [local, response, systemResponse] = await Promise.all([
      getLocalSettings(),
      requestControl('modelInventory'),
      requestControl('systemInfo'),
    ]);
    known = true;
    recommendation = isSystemInfoResult(systemResponse) ? recommendModel(systemResponse.system) : null;
    const anyInstalled = isModelInventoryResult(response) && response.inventory.variants.some((entry) => entry.cached);
    // Settings always shows the stored choice. Onboarding follows it too, except on a first run
    // (nothing installed yet), where the recommendation for this device is pre-selected; it is
    // saved when the user starts the download or picks a model.
    if (options.compact !== true || !initialized) {
      selectedVariant =
        options.compact === true && !anyInstalled && recommendation !== null ? recommendation.variant : local.modelVariant;
    }
    initialized = true;
    if (isModelInventoryResult(response)) {
      inventory = response.inventory;
      apply({ type: 'inventory', installed: installed(selectedVariant), active: inventory.activeDownload });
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
    isInstalled: () => installed(selectedVariant),
    destroy: off,
  };
}

/** Writes text only when it changed (no needless text-node churn on every progress event). */
function setText(node: HTMLElement, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}
