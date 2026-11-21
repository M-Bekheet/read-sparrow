/**
 * Offscreen document bootstrap: creates the single playback controller and connects it to the
 * service worker. The offscreen document owns audio and the model worker; it never reads the page.
 */

import type { OffscreenEvent } from '../shared/messages';
import { CONTENT_CHANNEL, isOffscreenCommandEnvelope, sendRuntimeMessage } from '../shared/messaging';
import { PlaybackController } from './controller';

function emit(event: OffscreenEvent): void {
  void sendRuntimeMessage({ channel: CONTENT_CHANNEL, event }).catch(() => {
    // The service worker may be restarting; the controller state is authoritative and will emit
    // the next state/position again, so a dropped event is not fatal.
  });
}

const controller = new PlaybackController({ emit });

chrome.runtime.onMessage.addListener((raw: unknown) => {
  if (!isOffscreenCommandEnvelope(raw)) return false;
  controller.handleCommand(raw.command);
  return false;
});
