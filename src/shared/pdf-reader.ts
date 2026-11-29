/**
 * Addresses of the PDF reader page (pdf.html). Pure helpers shared by the background, the popup,
 * the reader itself and the content script.
 *
 *   pdf.html                        empty reader: choose or drop a PDF file
 *   pdf.html?src=<url>              read the PDF at <url> (fetched by the reader page)
 *   pdf.html?src=<url>&h=<token>    Chrome: the bytes were already read from the tab (pdf-handoff)
 *   pdf.html?src=<url>&denied=1     Chrome: the user just said no to the permission prompt of the
 *                                   toolbar click; explain and offer the file picker, don't ask again
 */

export const READER_PAGE = 'pdf.html';

export interface ReaderParams {
  src: string | null;
  token: string | null;
  denied: boolean;
}

/** `base` is chrome.runtime.getURL(READER_PAGE). */
export function readerUrl(base: string, params: Partial<ReaderParams> = {}): string {
  const url = new URL(base);
  if (params.src) url.searchParams.set('src', params.src);
  if (params.token) url.searchParams.set('h', params.token);
  if (params.denied === true) url.searchParams.set('denied', '1');
  return url.toString();
}

export function parseReaderParams(search: string): ReaderParams {
  const params = new URLSearchParams(search);
  const src = params.get('src');
  const token = params.get('h');
  return {
    src: src !== null && /^(https?|file):/i.test(src) ? src : null,
    token: token !== null && /^[0-9a-f]{32}$/.test(token) ? token : null,
    denied: params.get('denied') === '1',
  };
}

/** True when `url` is this extension's reader page (`base` from chrome.runtime.getURL). */
export function isReaderUrl(url: string | null | undefined, base: string): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    const reader = new URL(base);
    // Not URL.origin: it is "null" for extension schemes in some engines, which would match any id.
    return parsed.protocol === reader.protocol && parsed.host === reader.host && parsed.pathname === reader.pathname;
  } catch {
    return false;
  }
}

/** Display name for a PDF URL: the decoded last path segment, or the host. */
export function pdfDisplayName(src: string): string {
  try {
    const url = new URL(src);
    const last = url.pathname.split('/').filter(Boolean).pop();
    return last ? decodeURIComponent(last) : url.hostname || 'PDF';
  } catch {
    return 'PDF';
  }
}
