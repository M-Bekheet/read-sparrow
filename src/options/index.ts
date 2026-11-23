/**
 * Options page (UI-5): engine/model variant and download status, the auto-scroll toggle, clearing
 * the downloaded model and resetting preferences.
 *
 * Model status and clearing go through a control request to the service worker, which creates the
 * offscreen document if needed and relays to the worker that owns the Cache API. Storage is read
 * directly — options pages are trusted extension pages and have `chrome.storage`.
 */

import { getVoice, getLanguage } from '../shared/languages';
import {
  DEFAULT_SYNC_SETTINGS,
  clampSpeed,
  getLocalSettings,
  getSyncSettings,
  setLocalSettings,
  setSyncSettings,
} from '../shared/settings';
import { isBackendPreference, type BackendPreference } from '../shared/model-plan';
import {
  CONTROL_CHANNEL,
  isControlFailure,
  isModelStatusResult,
  type ControlResponse,
} from '../shared/control';
import { sendRuntimeMessage } from '../shared/messaging';

const CONTROL_TIMEOUT_MS = 20_000;

function element<T extends HTMLElement = HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

function setText(id: string, text: string): void {
  const target = element<HTMLElement>(id);
  if (target !== null) target.textContent = text;
}

function formatMegabytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—';
  const megabytes = bytes / (1024 * 1024);
  const rounded = megabytes >= 99.5 ? Math.round(megabytes) : Math.round(megabytes * 10) / 10;
  return `about ${rounded} MB`;
}

function engineLabel(device: 'webgpu' | 'wasm'): string {
  return device === 'webgpu' ? 'WebGPU' : 'WASM';
}

function backendLabel(backend: BackendPreference): string {
  return backend === 'auto' ? 'Auto' : backend === 'webgpu' ? 'WebGPU' : 'WASM';
}

function announce(text: string, kind: 'info' | 'error' = 'info'): void {
  const status = element<HTMLElement>('status');
  if (status === null) return;
  status.textContent = text;
  status.dataset['kind'] = kind;
}

async function requestControl(
  request: Record<string, unknown>,
  timeoutMs = CONTROL_TIMEOUT_MS,
): Promise<ControlResponse> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const response = await Promise.race([
      sendRuntimeMessage({ channel: CONTROL_CHANNEL, ...request }),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('The voice engine did not answer in time.')), timeoutMs);
      }),
    ]);
    if (isModelStatusResult(response)) return response;
    if (isControlFailure(response)) return response;
    if (typeof response === 'object' && response !== null && (response as { ok?: unknown }).ok === true) {
      return { ok: true };
    }
    return { ok: false, error: 'Unexpected answer from the voice engine.' };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

async function refreshStatus(): Promise<void> {
  const local = await getLocalSettings();
  for (const input of document.querySelectorAll<HTMLInputElement>('input[name="backend"]')) {
    input.checked = input.value === local.backend;
  }

  setText('model', local.modelDownloaded ? 'Downloaded on this device' : 'Checking…');
  const response = await requestControl({ action: 'modelStatus' });
  if (isModelStatusResult(response)) {
    setText('model-size', `${formatMegabytes(response.bytes)} (${response.variant})`);
    setText(
      'model',
      response.cached ? `Downloaded on this device · ${engineLabel(response.device)}` : 'Not downloaded yet',
    );
    if (response.cached !== local.modelDownloaded) {
      await setLocalSettings({ modelDownloaded: response.cached });
    }
  } else if (isControlFailure(response)) {
    setText('model', 'Voice engine unavailable');
    setText('model-size', '—');
    announce(response.error, 'error');
  }
}

async function refreshPreferences(): Promise<void> {
  const [sync] = await Promise.all([getSyncSettings(), refreshStatus()]);
  const autoscroll = element<HTMLInputElement>('autoscroll');
  if (autoscroll !== null) autoscroll.checked = sync.autoScroll;

  const voiceLabel = (id: string): string => getVoice(id)?.label ?? id;
  setText(
    'voices',
    `${getLanguage('en').label}: ${voiceLabel(sync.voiceByLang.en)} · ${getLanguage('es').label}: ${voiceLabel(sync.voiceByLang.es)}`,
  );
  setText('speed', `${clampSpeed(sync.speed).toFixed(1)}x`);
}

function setBusy(busy: boolean): void {
  for (const id of ['clear-model', 'reset']) {
    const button = element<HTMLButtonElement>(id);
    if (button !== null) button.disabled = busy;
  }
  const page = document.getElementById('status');
  if (page !== null) page.setAttribute('aria-busy', busy ? 'true' : 'false');
}

function wire(): void {
  for (const input of document.querySelectorAll<HTMLInputElement>('input[name="backend"]')) {
    input.addEventListener('change', () => {
      if (!input.checked || !isBackendPreference(input.value)) return;
      const backend = input.value;
      void (async () => {
        // An explicit choice also forgets a remembered GPU failure, so "Auto" retries WebGPU.
        await setLocalSettings({ backend, gpuFailed: false });
        announce(`Backend set to ${backendLabel(backend)}.`);
        await refreshStatus();
      })();
    });
  }

  element<HTMLInputElement>('autoscroll')?.addEventListener('change', (event) => {
    const checked = (event.target as HTMLInputElement).checked;
    void setSyncSettings({ autoScroll: checked }).then(() => {
      announce(checked ? 'Auto-scroll on.' : 'Auto-scroll off.');
    });
  });

  element<HTMLButtonElement>('clear-model')?.addEventListener('click', () => {
    void (async () => {
      setBusy(true);
      announce('Clearing the downloaded model…');
      const response = await requestControl({ action: 'clearModel' }, 60_000);
      setBusy(false);
      if (isControlFailure(response)) {
        announce(response.error, 'error');
        return;
      }
      await setLocalSettings({ modelDownloaded: false });
      announce('Downloaded model cleared. It downloads again the next time you start reading.');
      await refreshStatus();
    })();
  });

  element<HTMLButtonElement>('reset')?.addEventListener('click', () => {
    void (async () => {
      setBusy(true);
      await Promise.all([
        setSyncSettings({
          voiceByLang: { ...DEFAULT_SYNC_SETTINGS.voiceByLang },
          speed: DEFAULT_SYNC_SETTINGS.speed,
          langOverride: DEFAULT_SYNC_SETTINGS.langOverride,
          autoScroll: DEFAULT_SYNC_SETTINGS.autoScroll,
        }),
        setLocalSettings({ backend: 'auto', modelVariant: 'auto', gpuFailed: false, playerPosition: null }),
      ]);
      setBusy(false);
      announce('Preferences reset. The downloaded model was kept.');
      await refreshPreferences();
    })();
  });
}

function main(): void {
  wire();
  void refreshPreferences();
}

main();
