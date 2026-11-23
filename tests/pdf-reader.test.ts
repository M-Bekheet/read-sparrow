import { describe, expect, it } from 'vitest';
import { isReaderUrl, parseReaderParams, pdfDisplayName, readerUrl } from '../src/shared/pdf-reader';

const BASE = 'chrome-extension://abc/pdf.html';

describe('PDF reader addresses', () => {
  it('round-trips the source URL and handoff token', () => {
    const url = readerUrl(BASE, { src: 'https://example.com/a b.pdf?x=1#p=2', token: 'a'.repeat(32) });
    expect(parseReaderParams(new URL(url).search)).toEqual({ src: 'https://example.com/a b.pdf?x=1#p=2', token: 'a'.repeat(32) });
  });

  it('accepts only http(s)/file sources and well-formed tokens', () => {
    expect(parseReaderParams('?src=javascript:alert(1)&h=zz')).toEqual({ src: null, token: null });
    expect(parseReaderParams('?src=file:///tmp/a.pdf').src).toBe('file:///tmp/a.pdf');
    expect(parseReaderParams('')).toEqual({ src: null, token: null });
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
