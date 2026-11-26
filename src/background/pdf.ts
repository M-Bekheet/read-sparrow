/**
 * PDF tabs: hand the document to the PDF reader page (pdf.html).
 *
 * Neither browser lets an extension read text inside its built-in PDF viewer (Chrome's is a
 * plugin behind a wrapper document; Firefox's PDF.js viewer refuses content scripts). The reader
 * page extracts the text with a bundled pdf.js and the normal content script reads it.
 *
 * Chrome: the action click grants activeTab for the PDF's origin, and a script injected into the
 * wrapper document can fetch the PDF same-origin (with the user's cookies) — no host permission
 * and no prompt. The same injection doubles as the PDF test (`document.contentType`), so PDFs
 * without ".pdf" in the URL are recognised too. Large files and failures fall back to the reader
 * fetching the URL itself (per-site permission, asked in the reader). A local file:// PDF always
 * takes that path: the tab cannot fetch or XHR its own file:// URL (measured, even with file
 * access on), so the reader asks once for the optional `file:///*` permission and reads it itself.
 *
 * Firefox: injection is impossible on PDF tabs, so the reader fetches the URL and asks the user
 * for that one site's permission first (optional_host_permissions) when needed.
 */

import { stashPdf } from '../shared/pdf-handoff';
import { READER_PAGE, readerUrl } from '../shared/pdf-reader';

/** Larger PDFs skip the in-tab copy (base64 through executeScript) and are fetched by the reader. */
export const MAX_TAB_COPY_BYTES = 40 * 1024 * 1024;

export type TabPdfProbe =
  | { pdf: false }
  | { pdf: true; data: string }
  | { pdf: true; error: string };

/**
 * Runs inside the tab (serialized by scripting.executeScript, so it must be self-contained).
 * Returns `{ pdf: false }` for ordinary pages, otherwise the PDF as base64 or an error.
 */
export async function probeTabForPdf(maxBytes: number): Promise<TabPdfProbe> {
  if (document.contentType !== 'application/pdf') return { pdf: false };
  try {
    const response = await fetch(location.href, { credentials: 'include' });
    if (!response.ok) return { pdf: true, error: `HTTP ${response.status}` };
    const declared = Number(response.headers.get('content-length') ?? '0');
    if (declared > maxBytes) return { pdf: true, error: 'too-large' };
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length > maxBytes) return { pdf: true, error: 'too-large' };
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    }
    return { pdf: true, data: btoa(binary) };
  } catch (error) {
    return { pdf: true, error: String(error) };
  }
}

function decodeBase64(data: string): Uint8Array {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/** Chrome only. Null when the tab is not a PDF; otherwise the reader URL to open. */
export async function chromeReaderForTab(tabId: number, url: string): Promise<string | null> {
  const [injection] = await chrome.scripting.executeScript({
    target: { tabId },
    func: probeTabForPdf,
    args: [MAX_TAB_COPY_BYTES],
  });
  const probe = injection?.result as TabPdfProbe | undefined;
  if (probe === undefined || !probe.pdf) return null;
  const base = chrome.runtime.getURL(READER_PAGE);
  if ('data' in probe) {
    try {
      const token = await stashPdf(url, decodeBase64(probe.data));
      return readerUrl(base, { src: url, token });
    } catch {
      // IndexedDB unavailable: let the reader fetch it.
    }
  }
  return readerUrl(base, { src: url });
}

/** Opens the reader in the same tab, so Back returns to the browser's own viewer. */
export async function openReaderInTab(tabId: number, url: string): Promise<void> {
  await chrome.tabs.update(tabId, { url });
}
