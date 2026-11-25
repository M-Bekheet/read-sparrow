/**
 * One-time cleanup after an update from a version that used Kokoro-82M (1.0.x): its model and
 * voices (92–326 MB in the `transformers-cache` Cache API store), its staged partial downloads
 * (the `kokoro-downloads` IndexedDB database) and its machine-local engine settings.
 *
 * Runs on every update and is idempotent: deleting a store that does not exist is a no-op. The
 * `modelDownloaded` hint is recomputed from the new pack, which an update never contains.
 */

import { isModelCached, removeLegacyModelFiles } from '../engine/download';
import { LEGACY_LOCAL_KEYS, setLocalSettings } from '../shared/settings';

export async function migrateAfterUpdate(): Promise<void> {
  await removeLegacyModelFiles();
  try {
    await chrome.storage.local.remove([...LEGACY_LOCAL_KEYS]);
  } catch {
    // Unknown keys are ignored by the settings normalizer anyway.
  }
  try {
    await setLocalSettings({ modelDownloaded: await isModelCached() });
  } catch {
    // The hint only affects onboarding copy; the cache is checked before every load.
  }
}
