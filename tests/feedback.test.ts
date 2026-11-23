import { describe, expect, it } from 'vitest';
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
    expect(shouldShowRatingPrompt({ successfulSessions: 2, ratingPromptDone: false })).toBe(false);
    expect(shouldShowRatingPrompt({ successfulSessions: 3, ratingPromptDone: false })).toBe(true);
    expect(shouldShowRatingPrompt({ successfulSessions: 9, ratingPromptDone: true })).toBe(false);
  });

  it('links to the store reviews', () => {
    expect(storeUrl('abc')).toBe('https://chromewebstore.google.com/detail/abc/reviews');
  });
});
