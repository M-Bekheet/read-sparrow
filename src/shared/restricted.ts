/**
 * Pages Chrome never lets an extension read. Checked before injecting the content script so the
 * user gets an explanation (popup) instead of silence or an injection error.
 *
 * This is intentionally data-driven and pure: the background worker only reacts to the result.
 */

export type RestrictedReason = 'browser-page' | 'web-store' | 'pdf-viewer';

export interface PageAccess {
  restricted: boolean;
  reason?: RestrictedReason;
  /** One-line explanation shown in the popup. */
  message?: string;
}

const RESTRICTED_SCHEMES = new Set([
  'chrome',
  'chrome-extension',
  'chrome-untrusted',
  'chrome-search',
  'devtools',
  'edge',
  'about',
  'view-source',
]);

const WEB_STORE_HOSTS = new Set(['chromewebstore.google.com']);

const MESSAGES: Record<RestrictedReason, string> = {
  'browser-page': "Chrome doesn't allow extensions to read browser pages like this one.",
  'web-store': "The Chrome Web Store doesn't allow extensions to read its pages.",
  'pdf-viewer': "Chrome's built-in PDF viewer doesn't allow extensions to read the document.",
};

function restricted(reason: RestrictedReason): PageAccess {
  return { restricted: true, reason, message: MESSAGES[reason] };
}

function parse(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

/** True for Chrome's PDF viewer: the tab URL is the PDF itself (optionally with a query or hash). */
export function looksLikePdfUrl(url: string): boolean {
  const parsed = parse(url);
  if (!parsed) return false;
  return /\.pdf$/i.test(parsed.pathname);
}

export function classifyPageUrl(url: string | null | undefined): PageAccess {
  if (!url) return restricted('browser-page');
  const parsed = parse(url);
  if (!parsed) return restricted('browser-page');

  const scheme = parsed.protocol.replace(/:$/, '').toLowerCase();
  if (RESTRICTED_SCHEMES.has(scheme)) return restricted('browser-page');

  const host = parsed.hostname.toLowerCase();
  if (WEB_STORE_HOSTS.has(host)) return restricted('web-store');
  if (host === 'chrome.google.com' && /^\/webstore(\/|$)/i.test(parsed.pathname)) {
    return restricted('web-store');
  }

  if (looksLikePdfUrl(url)) return restricted('pdf-viewer');

  return { restricted: false };
}

export function isRestrictedPage(url: string | null | undefined): boolean {
  return classifyPageUrl(url).restricted;
}
