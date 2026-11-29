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

/** AMO listing slug (fixed once the add-on is listed). */
export const AMO_SLUG = 'read-sparrow';

/**
 * Edge Add-ons listing ID: the product ID in
 * `https://microsoftedge.microsoft.com/addons/detail/<id>` (Edge assigns its own; it is not the
 * Chrome Web Store ID). PLACEHOLDER: empty until the Edge listing exists. While it is empty, Edge
 * users are never asked to rate the extension.
 */
export const EDGE_ADDONS_LISTING_ID = '';

/** The store a user rates the extension on. Edge runs the Chrome build, so it is told apart at run time. */
export type ReviewStore = 'chrome' | 'edge' | 'firefox';

export const STORE_NAMES: Readonly<Record<ReviewStore, string>> = {
  chrome: 'Chrome Web Store',
  edge: 'Edge Add-ons',
  firefox: 'Firefox Add-ons',
};

/** The parts of `navigator` used to recognise the browser. */
export interface NavigatorHints {
  userAgent?: string;
  userAgentData?: { brands?: ReadonlyArray<{ brand: string; version?: string }> };
}

/** Microsoft Edge, from User-Agent Client Hints or, failing that, the "Edg/" UA token. */
export function isEdge(nav: NavigatorHints): boolean {
  if (nav.userAgentData?.brands?.some((entry) => entry.brand === 'Microsoft Edge') === true) return true;
  return /\bEdg\//.test(nav.userAgent ?? '');
}

export function reviewStore(nav: NavigatorHints): ReviewStore {
  if (IS_FIREFOX) return 'firefox';
  return isEdge(nav) ? 'edge' : 'chrome';
}

/** Where users rate and review the extension; null when there is no listing to send them to. */
export function storeReviewUrl(store: ReviewStore, extensionId: string, edgeListingId: string = EDGE_ADDONS_LISTING_ID): string | null {
  switch (store) {
    case 'firefox':
      return `https://addons.mozilla.org/firefox/addon/${AMO_SLUG}/reviews/`;
    case 'edge':
      return edgeListingId === '' ? null : `https://microsoftedge.microsoft.com/addons/detail/${edgeListingId}`;
    case 'chrome':
      return `https://chromewebstore.google.com/detail/${extensionId}/reviews`;
  }
}
