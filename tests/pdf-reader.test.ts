import { describe, expect, it } from 'vitest';
import { isReaderUrl, parseReaderParams, pdfDisplayName, readerUrl } from '../src/shared/pdf-reader';

const BASE = 'chrome-extension://abc/pdf.html';

describe('PDF reader addresses', () => {
  it('round-trips the source URL and handoff token', () => {
    const url = readerUrl(BASE, { src: 'https://example.com/a b.pdf?x=1#p=2', token: 'a'.repeat(32) });
    expect(parseReaderParams(new URL(url).search)).toEqual({ src: 'https://example.com/a b.pdf?x=1#p=2', token: 'a'.repeat(32), denied: false });
  });

  it('carries a declined permission prompt, and only the exact flag', () => {
    const url = readerUrl(BASE, { src: 'file:///tmp/a.pdf', denied: true });
    expect(parseReaderParams(new URL(url).search)).toEqual({ src: 'file:///tmp/a.pdf', token: null, denied: true });
    expect(new URL(readerUrl(BASE, { src: 'file:///tmp/a.pdf', denied: false })).searchParams.has('denied')).toBe(false);
    expect(parseReaderParams('?src=file:///tmp/a.pdf&denied=true').denied).toBe(false);
  });

  it('accepts only http(s)/file sources and well-formed tokens', () => {
    expect(parseReaderParams('?src=javascript:alert(1)&h=zz')).toEqual({ src: null, token: null, denied: false });
    expect(parseReaderParams('?src=file:///tmp/a.pdf').src).toBe('file:///tmp/a.pdf');
    expect(parseReaderParams('')).toEqual({ src: null, token: null, denied: false });
  });

  it('recognises only this extension’s reader page', () => {
    expect(isReaderUrl(`${BASE}?src=x`, BASE)).toBe(true);
    expect(isReaderUrl('chrome-extension://other/pdf.html', BASE)).toBe(false);
    expect(isReaderUrl('chrome-extension://abc/options.html', BASE)).toBe(false);
    expect(isReaderUrl('https://abc/pdf.html', BASE)).toBe(false);
    expect(isReaderUrl(undefined, BASE)).toBe(false);
  });

  it('names a document after its file', () => {
    expect(pdfDisplayName('https://example.com/files/Annual%20Report.pdf')).toBe('Annual Report.pdf');
    expect(pdfDisplayName('https://example.com/')).toBe('example.com');
    expect(pdfDisplayName('nonsense')).toBe('PDF');
  });
});
