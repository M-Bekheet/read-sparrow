import { describe, expect, it } from 'vitest';
import { STORE_NAMES, isEdge, reviewStore, storeReviewUrl } from '../src/shared/platform';
import {
  browserVersion,
  contactUrl,
  isSuccessfulSession,
  issueUrl,
  shouldShowRatingPrompt,
  storeUrl,
} from '../src/shared/feedback';

describe('feedback links', () => {
  it('prefills the GitHub issue with diagnostics only', () => {
    const url = new URL(issueUrl({ version: '1.0.0', browser: 'Chrome 131', backend: 'WebGPU (fp32)' }));
    expect(url.origin + url.pathname).toBe('https://github.com/M-Bekheet/read-sparrow/issues/new');
    expect(url.searchParams.get('template')).toBe('bug_report.yml');
    expect(url.searchParams.get('version')).toBe('1.0.0');
    expect(url.searchParams.get('browser')).toBe('Chrome 131');
    expect(url.searchParams.get('backend')).toBe('WebGPU (fp32)');
    expect([...url.searchParams.keys()].sort()).toEqual(['backend', 'browser', 'template', 'version']);
    expect(new URL(issueUrl({ version: '1', browser: 'b', backend: 'c' }, 'feature')).searchParams.get('template')).toBe('feature_request.yml');
  });

  it('opens the contact form with the reason', () => {
    const url = new URL(contactUrl('collaboration'));
    expect(url.origin + url.pathname).toBe('https://bekheet.vercel.app/contact');
    expect(url.searchParams.get('reason')).toBe('collaboration');
  });

  it('reads the browser version from client hints or the UA string', () => {
    expect(browserVersion({ userAgentData: { brands: [{ brand: 'Not.A/Brand', version: '99' }, { brand: 'Google Chrome', version: '131' }] } })).toBe('Chrome 131');
    expect(browserVersion({ userAgent: 'Mozilla/5.0 ... Chrome/130.0.0.0 Safari/537.36 Edg/130.0' })).toBe('Edge 130');
    expect(browserVersion({ userAgent: 'Mozilla/5.0 (Macintosh; rv:140.0) Gecko/20100101 Firefox/140.0' })).toBe('Firefox 140');
    expect(browserVersion({ userAgent: 'Mozilla/5.0 Chrome/129.0.1 Safari' })).toBe('Chrome 129');
    expect(browserVersion({})).toBe('unknown');
  });
});

describe('rating prompt', () => {
  it('counts finished sessions or a minute of listening', () => {
    expect(isSuccessfulSession({ finished: true, listenedSeconds: 5 })).toBe(true);
    expect(isSuccessfulSession({ finished: false, listenedSeconds: 61 })).toBe(true);
    expect(isSuccessfulSession({ finished: false, listenedSeconds: 30 })).toBe(false);
  });

  it('shows once after three successful sessions', () => {
    expect(shouldShowRatingPrompt({ successfulSessions: 2, ratingPromptDone: false, canRate: true })).toBe(false);
    expect(shouldShowRatingPrompt({ successfulSessions: 3, ratingPromptDone: false, canRate: true })).toBe(true);
    expect(shouldShowRatingPrompt({ successfulSessions: 9, ratingPromptDone: true, canRate: true })).toBe(false);
  });

  it('is never shown without a store listing to rate on', () => {
    expect(shouldShowRatingPrompt({ successfulSessions: 3, ratingPromptDone: false, canRate: false })).toBe(false);
    expect(shouldShowRatingPrompt({ successfulSessions: 30, ratingPromptDone: false, canRate: false })).toBe(false);
  });
});

const CHROME_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const EDGE_UA = `${CHROME_UA} Edg/131.0.2903.70`;

describe('store review links', () => {
  it('recognises Edge from client hints or the UA string, and nothing else', () => {
    expect(isEdge({ userAgentData: { brands: [{ brand: 'Chromium', version: '131' }, { brand: 'Microsoft Edge', version: '131' }] } })).toBe(true);
    expect(isEdge({ userAgent: EDGE_UA })).toBe(true);
    expect(isEdge({ userAgent: CHROME_UA, userAgentData: { brands: [{ brand: 'Google Chrome', version: '131' }] } })).toBe(false);
    expect(isEdge({ userAgent: 'Mozilla/5.0 Chrome/131.0 Safari/537.36 Edge-Cloud/1' })).toBe(false);
    expect(isEdge({})).toBe(false);
  });

  it('keeps Chrome on the Chrome Web Store reviews', () => {
    expect(reviewStore({ userAgent: CHROME_UA })).toBe('chrome');
    expect(storeUrl({ userAgent: CHROME_UA }, 'abc')).toBe('https://chromewebstore.google.com/detail/abc/reviews');
  });

  it('sends Edge to its own listing, and nowhere while the listing ID is unset', () => {
    expect(reviewStore({ userAgent: EDGE_UA })).toBe('edge');
    expect(storeUrl({ userAgent: EDGE_UA }, 'abc')).toBeNull();
    expect(storeReviewUrl('edge', 'abc', 'edgeproductid123')).toBe('https://microsoftedge.microsoft.com/addons/detail/edgeproductid123');
    expect(STORE_NAMES.edge).toBe('Edge Add-ons');
  });

  it('keeps Firefox on its AMO reviews page', () => {
    expect(storeReviewUrl('firefox', 'ignored')).toBe('https://addons.mozilla.org/firefox/addon/read-sparrow/reviews/');
  });
});
