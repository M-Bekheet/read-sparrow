/**
 * The browser this bundle was built for. `__BROWSER__` is a build-time constant (scripts/build.mjs
 * `--browser=chrome|firefox`), so each bundle carries only its own browser's branches: the Firefox
 * build contains no `chrome.offscreen` calls and the Chrome build no Firefox-only paths.
 *
 * The code itself always uses the `chrome.*` namespace: Firefox provides it as an alias of
 * `browser.*` (promise-returning in Manifest V3), so no polyfill is needed.
 */

export type BrowserKind = 'chrome' | 'firefox';

export const BROWSER: BrowserKind = __BROWSER__;

export const IS_FIREFOX = __BROWSER__ === 'firefox';

/** The browser's name as users know it, for messages such as "Firefox doesn't allow…". */
export const BROWSER_NAME = IS_FIREFOX ? 'Firefox' : 'Chrome';

/** Where users rate and review the extension. */
export const STORE_NAME = IS_FIREFOX ? 'Firefox Add-ons' : 'Chrome Web Store';

/** AMO listing slug (fixed once the add-on is listed). */
export const AMO_SLUG = 'read-sparrow';

export function storeReviewUrl(extensionId: string): string {
  return IS_FIREFOX
    ? `https://addons.mozilla.org/firefox/addon/${AMO_SLUG}/reviews/`
    : `https://chromewebstore.google.com/detail/${extensionId}/reviews`;
}
