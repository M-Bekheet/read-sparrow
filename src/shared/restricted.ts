/**
 * Pages the browser never lets an extension read. Checked before injecting the content script so
 * the user gets an explanation (popup) instead of silence or an injection error.
 *
 * This is intentionally data-driven and pure: the background worker only reacts to the result. The
 * browser is a parameter (defaulting to the build's) so both browsers' rules are unit-tested.
 */

import { BROWSER, type BrowserKind } from './platform';

export type RestrictedReason = 'browser-page' | 'web-store';

export interface PageAccess {
  restricted: boolean;
  /** The URL names a PDF: open it in the PDF reader page instead of injecting. */
  pdf?: boolean;
  reason?: RestrictedReason;
  /** One-line explanation shown in the popup. */
  message?: string;
}

const RESTRICTED_SCHEMES: Record<BrowserKind, ReadonlySet<string>> = {
  chrome: new Set([
    'chrome',
    'chrome-extension',
    'chrome-untrusted',
    'chrome-search',
    'devtools',
    'edge',
    'about',
    'view-source',
  ]),
  firefox: new Set(['about', 'moz-extension', 'resource', 'chrome', 'view-source', 'jar', 'blob']),
};

/**
 * Store and account hosts the browser blocks for every extension: Chrome's Web Store, and the
 * default `extensions.webextensions.restrictedDomains` list in Firefox.
 */
const STORE_HOSTS: Record<BrowserKind, ReadonlySet<string>> = {
  chrome: new Set(['chromewebstore.google.com']),
  firefox: new Set([
    'accounts-static.cdn.mozilla.net',
    'accounts.firefox.com',
    'addons.cdn.mozilla.net',
    'addons.mozilla.org',
    'api.accounts.firefox.com',
    'content.cdn.mozilla.net',
    'discovery.addons.mozilla.org',
    'install.mozilla.org',
    'oauth.accounts.firefox.com',
    'profile.accounts.firefox.com',
    'support.mozilla.org',
    'sync.services.mozilla.com',
  ]),
};

function messages(browser: BrowserKind): Record<RestrictedReason, string> {
  const name = browser === 'firefox' ? 'Firefox' : 'Chrome';
  return {
    'browser-page': `${name} doesn't allow extensions to read this page.`,
    'web-store':
      browser === 'firefox'
        ? "Firefox doesn't allow extensions to read Mozilla's add-on and account pages."
        : "The Chrome Web Store doesn't allow extensions to read its pages.",
  };
}

/** The generic "can't read this page" line for the current browser. */
export function restrictedMessage(reason: RestrictedReason = 'browser-page', browser: BrowserKind = BROWSER): string {
  return messages(browser)[reason];
}

function restricted(reason: RestrictedReason, browser: BrowserKind): PageAccess {
  return { restricted: true, reason, message: messages(browser)[reason] };
}

function parse(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

/** True when the URL path names a PDF (the tab URL of a built-in PDF viewer is the PDF itself). */
export function looksLikePdfUrl(url: string): boolean {
  const parsed = parse(url);
  if (!parsed) return false;
  return /\.pdf$/i.test(parsed.pathname);
}

export function classifyPageUrl(url: string | null | undefined, browser: BrowserKind = BROWSER): PageAccess {
  if (!url) return restricted('browser-page', browser);
  const parsed = parse(url);
  if (!parsed) return restricted('browser-page', browser);

  const scheme = parsed.protocol.replace(/:$/, '').toLowerCase();
  if (RESTRICTED_SCHEMES[browser].has(scheme)) return restricted('browser-page', browser);

  const host = parsed.hostname.toLowerCase();
  if (STORE_HOSTS[browser].has(host)) return restricted('web-store', browser);
  if (browser === 'chrome' && host === 'chrome.google.com' && /^\/webstore(\/|$)/i.test(parsed.pathname)) {
    return restricted('web-store', browser);
  }

  // The built-in PDF viewers can't be read directly, but the PDF reader page can read the file.
  if (looksLikePdfUrl(url)) return { restricted: false, pdf: true };

  return { restricted: false };
}

/**
 * Why injecting failed on a page that looked readable. Local files need a browser setting (Chrome)
 * or are off limits (Firefox); both can still be read by choosing the file in the PDF reader.
 */
export function injectionFailedMessage(url: string | null | undefined, browser: BrowserKind = BROWSER): string {
  if (url?.toLowerCase().startsWith('file:')) {
    return browser === 'firefox'
      ? "Firefox doesn't let extensions read local files. For a PDF, open the PDF reader and choose the file."
      : 'Chrome blocks local files unless "Allow access to file URLs" is on for Read Sparrow (Manage extension). For a PDF, you can also open the PDF reader and choose the file.';
  }
  return browser === 'firefox'
    ? "Firefox doesn't allow extensions to read this page. If it's a PDF, open the PDF reader and choose the file."
    : messages(browser)['browser-page'];
}

export function isRestrictedPage(url: string | null | undefined, browser: BrowserKind = BROWSER): boolean {
  return classifyPageUrl(url, browser).restricted;
}
