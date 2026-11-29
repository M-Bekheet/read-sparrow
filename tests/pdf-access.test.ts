// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { offerAccess, type AccessRequest } from '../src/pdf/access';
import { LOCAL_FILES, isLocalPdf, localPdfReaderUrl, requestLocalPdfAccess } from '../src/background/pdf';
import { parseReaderParams } from '../src/shared/pdf-reader';

const SITE: AccessRequest = {
  pattern: 'https://example.com/*',
  local: false,
  host: 'example.com',
  label: 'Allow reading this PDF',
  denied: false,
};
const LOCAL: AccessRequest = { pattern: LOCAL_FILES, local: true, host: null, label: 'Allow reading this PDF', denied: false };
const BYTES = new Uint8Array([37, 80, 68, 70]);

function ui(answers: boolean[]) {
  const button = document.createElement('button');
  button.hidden = true;
  const statuses: string[] = [];
  const request = vi.fn(async (_origins: string[]) => answers.shift() ?? false);
  return { button, statuses, request, setStatus: (text: string) => statuses.push(text) };
}

describe('reader permission button', () => {
  it('asks only on click, then loads the PDF when the user allows it', async () => {
    const view = ui([true]);
    const load = vi.fn(async () => BYTES);
    const result = offerAccess(view, SITE, load);
    expect(view.button.hidden).toBe(false);
    expect(view.button.textContent).toBe('Allow reading this PDF');
    expect(view.statuses.at(-1)).toContain('download files from example.com');
    expect(view.request).not.toHaveBeenCalled();

    view.button.click();
    await expect(result).resolves.toBe(BYTES);
    expect(view.request).toHaveBeenCalledWith(['https://example.com/*']);
    expect(view.button.hidden).toBe(true);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('after a no, explains, points to the file picker and never asks again', async () => {
    const view = ui([false]);
    const load = vi.fn(async () => BYTES);
    const result = offerAccess(view, LOCAL, load);
    view.button.click();
    await expect(result).resolves.toBeNull();
    expect(view.statuses.at(-1)).toBe('Permission not given. You can still open the file with “Open a PDF file”.');
    expect(view.button.hidden).toBe(true);
    view.button.click();
    expect(view.request).toHaveBeenCalledTimes(1);
    expect(load).not.toHaveBeenCalled();
  });

  it('offers no button when the toolbar prompt was just declined', async () => {
    const view = ui([true]);
    await expect(offerAccess(view, { ...SITE, denied: true }, async () => BYTES)).resolves.toBeNull();
    expect(view.button.hidden).toBe(true);
    expect(view.statuses).toEqual(['Permission not given. You can still save the PDF and open it with “Open a PDF file”.']);
    expect(view.request).not.toHaveBeenCalled();
  });

  it('maps a load failure after the grant (local files with file access off)', async () => {
    const view = ui([true]);
    const result = offerAccess(view, LOCAL, async () => Promise.reject(new TypeError('Failed to fetch')), () => new Error('file access off'));
    view.button.click();
    await expect(result).rejects.toThrow('file access off');
  });
});

describe('local PDF permission in the toolbar click (Chrome)', () => {
  afterEach(() => vi.unstubAllGlobals());

  function stubRequest(impl: () => Promise<boolean>) {
    const request = vi.fn(impl);
    vi.stubGlobal('chrome', { permissions: { request } });
    return request;
  }

  it('recognises local PDFs only', () => {
    expect(isLocalPdf('file:///Users/me/paper.pdf')).toBe(true);
    expect(isLocalPdf('FILE:///C:/Docs/Paper.PDF')).toBe(true);
    expect(isLocalPdf('file:///Users/me/notes.html')).toBe(false);
    expect(isLocalPdf('https://example.com/paper.pdf')).toBe(false);
    expect(isLocalPdf(undefined)).toBe(false);
  });

  it('asks for local files synchronously, in the same call (granted)', async () => {
    const request = stubRequest(async () => true);
    const answer = requestLocalPdfAccess('file:///tmp/a.pdf');
    // Called before anything was awaited: still inside the user gesture.
    expect(request).toHaveBeenCalledWith({ origins: ['file:///*'] });
    await expect(answer).resolves.toBe(true);
    const url = localPdfReaderUrl('chrome-extension://abc/pdf.html', 'file:///tmp/a.pdf', true);
    expect(parseReaderParams(new URL(url).search)).toEqual({ src: 'file:///tmp/a.pdf', token: null, denied: false });
  });

  it('passes a no on to the reader, which then does not ask again (denied)', async () => {
    stubRequest(async () => false);
    const answer = await requestLocalPdfAccess('file:///tmp/a.pdf');
    expect(answer).toBe(false);
    const url = localPdfReaderUrl('chrome-extension://abc/pdf.html', 'file:///tmp/a.pdf', answer);
    expect(parseReaderParams(new URL(url).search).denied).toBe(true);
  });

  it('falls back to the reader button when Chrome refuses to ask (no gesture)', async () => {
    stubRequest(async () => Promise.reject(new Error('This function must be called during a user gesture')));
    const answer = await requestLocalPdfAccess('file:///tmp/a.pdf');
    expect(answer).toBeNull();
    const url = localPdfReaderUrl('chrome-extension://abc/pdf.html', 'file:///tmp/a.pdf', answer);
    expect(parseReaderParams(new URL(url).search).denied).toBe(false);

    vi.stubGlobal('chrome', { permissions: { request: () => { throw new Error('not allowed'); } } });
    await expect(requestLocalPdfAccess('file:///tmp/a.pdf')).resolves.toBeNull();
  });

  it('asks nothing for web pages and site PDFs', () => {
    const request = stubRequest(async () => true);
    expect(requestLocalPdfAccess('https://example.com/a.pdf')).toBeNull();
    expect(requestLocalPdfAccess('file:///tmp/page.html')).toBeNull();
    expect(requestLocalPdfAccess(undefined)).toBeNull();
    expect(request).not.toHaveBeenCalled();
  });
});
