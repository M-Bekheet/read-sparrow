import { describe, expect, it } from 'vitest';
import { classifyPageUrl, injectionFailedMessage, isRestrictedPage, looksLikePdfUrl } from '../src/shared/restricted';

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

  it('sends PDF URLs to the PDF reader instead of refusing them', () => {
    for (const url of ['https://example.com/report.pdf', 'https://example.com/report.PDF?download=1', 'file:///Users/me/files/report.pdf#page=3']) {
      expect(classifyPageUrl(url), url).toEqual({ restricted: false, pdf: true });
      expect(classifyPageUrl(url, 'firefox'), url).toEqual({ restricted: false, pdf: true });
    }
    expect(looksLikePdfUrl('https://example.com/report.pdf')).toBe(true);
    // A PDF mentioned in a query string is a normal HTML page.
    expect(looksLikePdfUrl('https://example.com/view?file=report.pdf')).toBe(false);
    expect(classifyPageUrl('https://example.com/view?file=report.pdf')).toEqual({ restricted: false });
  });

  it('explains failed injections, with the local-file case per browser', () => {
    expect(injectionFailedMessage('file:///tmp/a.html', 'chrome')).toContain('Allow access to file URLs');
    expect(injectionFailedMessage('file:///tmp/a.pdf', 'firefox')).toContain('choose the file');
    expect(injectionFailedMessage('https://example.com/', 'firefox')).toContain('PDF reader');
    expect(injectionFailedMessage('https://example.com/', 'chrome')).toContain("Chrome doesn't allow");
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
