/**
 * Extension-page side of the control channel: requests go to the service worker, which creates
 * the offscreen document if needed and relays them; download progress arrives as broadcasts.
 */

import {
  CONTROL_CHANNEL,
  isBenchmarkResult,
  isControlFailure,
  isModelDownloadEvent,
  isModelInventoryResult,
  isModelStatusResult,
  isSystemInfoResult,
  type ControlAction,
  type ControlResponse,
  type ModelDownloadEvent,
} from '../shared/control';
import type { ModelVariant } from '../engine/download';
import type { Lang } from '../shared/languages';
import { sendRuntimeMessage } from '../shared/messaging';

const DEFAULT_TIMEOUT_MS = 20_000;

export async function requestControl(
  action: ControlAction,
  options: { variant?: ModelVariant; lang?: Lang; voice?: string; timeoutMs?: number } = {},
): Promise<ControlResponse> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const response = await Promise.race([
      sendRuntimeMessage({
        channel: CONTROL_CHANNEL,
        action,
        ...(options.variant === undefined ? {} : { variant: options.variant }),
        ...(options.lang === undefined ? {} : { lang: options.lang }),
        ...(options.voice === undefined ? {} : { voice: options.voice }),
      }),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error('The voice engine did not answer in time.')),
          options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        );
      }),
    ]);
    if (
      isModelStatusResult(response) ||
      isModelInventoryResult(response) ||
      isSystemInfoResult(response) ||
      isBenchmarkResult(response) ||
      isControlFailure(response)
    ) {
      return response;
    }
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

export function onModelDownload(listener: (event: ModelDownloadEvent) => void): () => void {
  const handler = (message: unknown): void => {
    if (isModelDownloadEvent(message)) listener(message);
  };
  chrome.runtime.onMessage.addListener(handler);
  return () => chrome.runtime.onMessage.removeListener(handler);
}

/** Free space estimate for the extension origin, or null when unknown. */
export async function availableBytes(): Promise<number | null> {
  try {
    const estimate = await navigator.storage?.estimate?.();
    if (estimate?.quota === undefined || estimate.usage === undefined) return null;
    return Math.max(0, estimate.quota - estimate.usage);
  } catch {
    return null;
  }
}
