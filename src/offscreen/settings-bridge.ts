/**
 * Settings access for the offscreen document.
 *
 * Chrome exposes only `chrome.runtime` inside an offscreen document, so `chrome.storage` is not
 * available there. All reads and writes go through the service worker over the settings channel;
 * the service worker owns the storage API (and is the context that also has the localized
 * defaults). This module also keeps the last snapshot in memory so playback never waits on a
 * message round trip for something it already read.
 */

import type { EnginePreference, LocalSettings, SyncSettings } from '../shared/settings';
import {
  DEFAULT_LOCAL_SETTINGS,
  DEFAULT_SYNC_SETTINGS,
  normalizeLocalSettings,
  normalizeSyncSettings,
} from '../shared/settings';
import {
  SETTINGS_CHANNEL,
  type SettingsRequest,
  type SettingsResponse,
} from '../shared/control';
import { sendRuntimeMessage } from '../shared/messaging';
import type { SettingsPort } from './controller';

export interface SettingsSnapshot {
  sync: SyncSettings;
  local: LocalSettings;
}

export function defaultSettingsSnapshot(): SettingsSnapshot {
  return {
    sync: { ...DEFAULT_SYNC_SETTINGS, voiceByLang: { ...DEFAULT_SYNC_SETTINGS.voiceByLang } },
    local: { ...DEFAULT_LOCAL_SETTINGS },
  };
}

function parseResponse(raw: unknown): SettingsSnapshot {
  const response = raw as SettingsResponse | undefined;
  if (response === undefined || response.channel !== SETTINGS_CHANNEL || response.ok !== true) {
    throw new Error('settings request failed');
  }
  return {
    sync: normalizeSyncSettings(response.sync),
    local: normalizeLocalSettings(response.local),
  };
}

async function request(request: SettingsRequest): Promise<SettingsSnapshot> {
  return parseResponse(await sendRuntimeMessage(request));
}

/**
 * Controller-facing port. Reads are cached; a failed read falls back to defaults so a service
 * worker restart can never block reading (the next session re-reads).
 */
export class RuntimeSettingsPort implements SettingsPort {
  private snapshot: SettingsSnapshot | null = null;
  private readonly listeners = new Set<(snapshot: SettingsSnapshot) => void>();

  async load(): Promise<{ sync: SyncSettings; engine: EnginePreference }> {
    try {
      const snapshot = await request({ channel: SETTINGS_CHANNEL, op: 'get' });
      this.snapshot = snapshot;
      return { sync: snapshot.sync, engine: snapshot.local.engine };
    } catch {
      const fallback = defaultSettingsSnapshot();
      this.snapshot = fallback;
      return { sync: fallback.sync, engine: fallback.local.engine };
    }
  }

  async save(patch: { engine?: EnginePreference; modelDownloaded?: boolean }): Promise<void> {
    if (this.snapshot !== null) {
      this.snapshot = {
        ...this.snapshot,
        local: {
          ...this.snapshot.local,
          ...(patch.engine === undefined ? {} : { engine: patch.engine }),
          ...(patch.modelDownloaded === undefined ? {} : { modelDownloaded: patch.modelDownloaded }),
        },
      };
    }
    try {
      await request({ channel: SETTINGS_CHANNEL, op: 'save', ...patch });
    } catch {
      // Persisting the device is a convenience; playback must not fail because storage is busy.
    }
    if (this.snapshot !== null) {
      for (const listener of [...this.listeners]) listener(this.snapshot);
    }
  }

  /** Last known snapshot (tests/diagnostics), without a round trip. */
  cached(): SettingsSnapshot | null {
    return this.snapshot;
  }

  onSnapshot(listener: (snapshot: SettingsSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
