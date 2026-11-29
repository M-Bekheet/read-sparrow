/**
 * Per-browser manifests from one template. static/manifest.json is the Chrome manifest; the
 * Firefox one is derived from it here (used by scripts/build.mjs, checked by tests/manifest.test.ts).
 */

/**
 * Firefox add-on identity. The ID is permanent once the add-on is listed on AMO. 140 is the first
 * Firefox with the CSS Custom Highlight API (the highlighter) and with `data_collection_permissions`
 * on desktop.
 */
export const GECKO_ID = 'read-sparrow@read-sparrow.vercel.app';
export const FIREFOX_MIN_VERSION = '140.0';

/**
 * The Firefox manifest, derived from the Chrome template:
 *   - background: an event page (`scripts`); Firefox has no extension service workers. The page
 *     hosts offscreen.html in an iframe (src/background/offscreen.ts) instead of chrome.offscreen.
 *   - `menus` instead of `contextMenus` (same API; only `menus` gives content scripts
 *     `menus.getTargetElement`, which "Read from here" uses to find the right-clicked element).
 *   - drops `offscreen` (no such permission), the optional `file:///*` host (Firefox doesn't let
 *     extensions read local files; the reader uses the file picker there), `minimum_chrome_version`, and the COOP/COEP keys
 *     (Chrome-only; Firefox extension pages are not cross-origin isolated, so WASM runs one thread).
 *   - options_ui instead of options_page (same page, opened in a tab).
 *   - browser_specific_settings.gecko: the add-on ID (required for MV3 on AMO), the minimum
 *     version, and the data-collection declaration: none.
 */
export function firefoxManifest(chrome) {
  const manifest = structuredClone(chrome);
  manifest.background = { scripts: [chrome.background.service_worker], type: 'module' };
  manifest.permissions = chrome.permissions
    .filter((permission) => permission !== 'offscreen')
    .map((permission) => (permission === 'contextMenus' ? 'menus' : permission));
  manifest.optional_host_permissions = chrome.optional_host_permissions.filter((host) => !host.startsWith('file:'));
  delete manifest.minimum_chrome_version;
  delete manifest.cross_origin_embedder_policy;
  delete manifest.cross_origin_opener_policy;
  if (manifest.options_page !== undefined) {
    manifest.options_ui = { page: manifest.options_page, open_in_tab: true };
    delete manifest.options_page;
  }
  manifest.browser_specific_settings = {
    gecko: {
      id: GECKO_ID,
      strict_min_version: FIREFOX_MIN_VERSION,
      data_collection_permissions: { required: ['none'] },
    },
    // Not a claim of Android support (the AMO listing is desktop-only): data_collection_permissions
    // exists on Android from 142, and without this the Android minimum would default to 140.
    gecko_android: { strict_min_version: '142.0' },
  };
  return manifest;
}
