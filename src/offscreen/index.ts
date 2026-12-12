/**
 * Offscreen document bootstrap: creates the single playback controller and connects it to the
 * service worker. The offscreen document owns audio and the model worker; it never reads the page.
 *
 * Chrome exposes only `chrome.runtime` here, so settings go through the service worker and the
 * options page's model-status / clear-model requests arrive relayed from the service worker.
 */

import type { OffscreenEvent } from '../shared/messages';
import { CONTENT_CHANNEL, isOffscreenCommandEnvelope, sendRuntimeMessage } from '../shared/messaging';
import {
  CONTROL_CHANNEL,
  isControlRequest,
  type ControlRequest,
  type ControlResponse,
} from '../shared/control';
import { PlaybackController } from './controller';
import { MediaKeys, commandForMediaKey } from './media-keys';
import { PRODUCT_NAME } from '../shared/brand';
import { RuntimeSettingsPort } from './settings-bridge';

/** TEST_HOOK builds only: observability channel consumed by the e2e content-script hook. */
const DEBUG_CHANNEL = 'read-aloud:debug';

// Created before the controller so the first state event can reach it; it only reads the
// controller from inside media-key handlers, which run later.
const mediaKeys = new MediaKeys({
  document,
  mediaSession: navigator.mediaSession,
  title: PRODUCT_NAME,
  onCommand: (key) => {
    const scope = controller.getScope();
    if (scope === null) return;
    const command = commandForMediaKey(key, controller.getState(), scope);
    if (command !== null) controller.handleCommand(command);
  },
});

function emit(event: OffscreenEvent): void {
  if (event.type === 'state') mediaKeys.update(event.state);
  void sendRuntimeMessage({ channel: CONTENT_CHANNEL, event }).catch(() => {
    // The service worker may be restarting; the controller state is authoritative and will emit
    // the next state/position again, so a dropped event is not fatal.
  });
}

const controller = new PlaybackController({
  emit,
  settings: new RuntimeSettingsPort(),
  broadcast: (event) => {
    void sendRuntimeMessage(event).catch(() => {
      // No extension page is listening (the options page was closed); the next one asks again.
    });
  },
  closeOffscreen: () => {
    // Free the model's memory after the idle time without playback; the next play recreates this document and
    // reloads the model from the Cache API.
    void sendRuntimeMessage({ channel: CONTROL_CHANNEL, action: 'closeOffscreen' }).catch(() => {});
  },
  // TEST_HOOK builds only (dead-code eliminated otherwise): synthesis numbers for the M0 gate.
  ...(__TEST_HOOK__
    ? {
        onSynthesisStats: (stats: unknown): void => {
          void sendRuntimeMessage({ channel: DEBUG_CHANNEL, stats }).catch(() => {});
        },
      }
    : {}),
});

async function handleControl(request: ControlRequest): Promise<ControlResponse> {
  try {
    switch (request.action) {
      case 'modelStatus': {
        const status = await controller.modelStatus(request.variant);
        return { ok: true, ...status };
      }
      case 'clearModel':
        await controller.clearModel();
        return { ok: true };
      case 'modelInventory':
        return { ok: true, inventory: await controller.modelInventory() };
      case 'downloadModel':
        if (request.variant === undefined) return { ok: false, error: 'No model variant given' };
        await controller.downloadModel(request.variant);
        return { ok: true };
      case 'cancelDownload':
        controller.cancelModelDownload();
        return { ok: true };
      case 'systemInfo':
        return { ok: true, system: await controller.systemInfo() };
      case 'benchmark':
        return { ok: true, benchmark: await controller.benchmark(request.variant) };
      case 'previewVoice':
        if (request.lang === undefined || request.voice === undefined) {
          return { ok: false, error: 'No voice given' };
        }
        await controller.previewVoice(request.lang, request.voice, request.variant);
        return { ok: true };
      case 'stopPreview':
        controller.stopPreview();
        return { ok: true };
      case 'deleteVariant':
        if (request.variant === undefined) return { ok: false, error: 'No model variant given' };
        await controller.deleteVariant(request.variant);
        return { ok: true };
      default:
        return { ok: false, error: 'Unsupported control request' };
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

chrome.runtime.onMessage.addListener(
  (raw: unknown, _sender: chrome.runtime.MessageSender, sendResponse: (response: unknown) => void) => {
    if (isOffscreenCommandEnvelope(raw)) {
      controller.handleCommand(raw.command);
      // Acknowledge delivery: the service worker's send retry loop treats a missing answer as a
      // failed delivery and would replay the command (e.g. startSession twice).
      sendResponse({ ok: true });
      return false;
    }
    // Only the copy the service worker relays is answered here; the original (unrelayed) request is
    // handled by the service worker, which is the only context that can create this document.
    if (isControlRequest(raw) && raw.relayed === true) {
      void handleControl(raw).then(sendResponse);
      return true;
    }
    return false;
  },
);
