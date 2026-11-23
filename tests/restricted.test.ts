import { describe, expect, it } from 'vitest';
import { classifyPageUrl, isRestrictedPage, looksLikePdfUrl } from '../src/shared/restricted';

describe('restricted pages', () => {
  it('blocks browser-internal schemes', () => {
    for (const url of [
      'chrome://extensions',
      'chrome-extension://abcdefghijklmnop/offscreen.html',
      'edge://settings',
      'about:blank',
      'view-source:https://example.com',
      'chrome-untrusted://new-tab-page',
      'devtools://devtools/bundled/inspector.html',
    ]) {
      expect(isRestrictedPage(url), url).toBe(true);
      expect(classifyPageUrl(url).reason, url).toBe('browser-page');
      expect(classifyPageUrl(url).message, url).toBeTruthy();
    }
  });

  it('blocks the Chrome Web Store on both hosts', () => {
    expect(classifyPageUrl('https://chromewebstore.google.com/detail/abc').reason).toBe('web-store');
    expect(classifyPageUrl('https://chrome.google.com/webstore/category/extensions').reason).toBe('web-store');
    // Other Google properties are readable.
    expect(isRestrictedPage('https://chrome.google.com/other/page')).toBe(false);
    expect(isRestrictedPage('https://www.google.com/search?q=test')).toBe(false);
  });

  it('blocks Chrome’s PDF viewer (the tab URL is the PDF)', () => {
    expect(isRestrictedPage('https://example.com/report.pdf')).toBe(true);
    expect(isRestrictedPage('https://example.com/report.PDF?download=1')).toBe(true);
    expect(isRestrictedPage('https://example.com/files/report.pdf#page=3')).toBe(true);
    expect(classifyPageUrl('https://example.com/report.pdf').reason).toBe('pdf-viewer');
    expect(looksLikePdfUrl('https://example.com/report.pdf')).toBe(true);
    // A PDF mentioned in a query string is a normal HTML page.
    expect(looksLikePdfUrl('https://example.com/view?file=report.pdf')).toBe(false);
    expect(isRestrictedPage('https://example.com/view?file=report.pdf')).toBe(false);
  });

  it('allows normal pages', () => {
    for (const url of [
      'https://example.com/article',
      'http://localhost:3000/',
      'https://en.wikipedia.org/wiki/Kokoro',
      'https://example.com/%E2%9C%93',
    ]) {
      expect(classifyPageUrl(url)).toEqual({ restricted: false });
    }
  });

  it('applies Firefox rules in the Firefox build', () => {
    for (const url of ['about:addons', 'moz-extension://abc/options.html', 'resource://pdf.js/web/viewer.html', 'view-source:https://example.com']) {
      expect(classifyPageUrl(url, 'firefox').reason, url).toBe('browser-page');
    }
    expect(classifyPageUrl('https://addons.mozilla.org/en-US/firefox/', 'firefox').reason).toBe('web-store');
    expect(classifyPageUrl('https://support.mozilla.org/kb/', 'firefox').reason).toBe('web-store');
    expect(classifyPageUrl('about:blank', 'firefox').message).toContain('Firefox');
    // Chrome's store is an ordinary page in Firefox, and the other way round.
    expect(isRestrictedPage('https://chromewebstore.google.com/detail/abc', 'firefox')).toBe(false);
    expect(isRestrictedPage('https://addons.mozilla.org/en-US/firefox/', 'chrome')).toBe(false);
    expect(classifyPageUrl('chrome://settings', 'chrome').message).toContain('Chrome');
  });

  it('treats missing and malformed URLs as unreadable', () => {
    expect(isRestrictedPage(undefined)).toBe(true);
    expect(isRestrictedPage(null)).toBe(true);
    expect(isRestrictedPage('')).toBe(true);
    expect(isRestrictedPage('not a url')).toBe(true);
  });
});
