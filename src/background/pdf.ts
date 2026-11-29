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
 * fetching the URL itself (per-site permission, asked in the reader with an "Allow reading this
 * PDF" button). A local file:// PDF always takes that path: the tab cannot fetch or XHR its own
 * file:// URL (measured, even with file access on), so the reader reads it itself with the optional
 * `file:///*` permission. That permission is asked for in the toolbar click or shortcut itself
 * (`requestLocalPdfAccess`), so the user answers one prompt and the PDF opens; when Chrome does not
 * let the click ask, the reader shows the button instead. Nothing is ever requested without a click.
 *
 * Firefox: injection is impossible on PDF tabs, so the reader fetches the URL and asks the user
 * for that one site's permission first (optional_host_permissions) when needed.
 */

import { stashPdf } from '../shared/pdf-handoff';
import { READER_PAGE, readerUrl } from '../shared/pdf-reader';
import { looksLikePdfUrl } from '../shared/restricted';

/** Chrome: the optional permission the reader needs to read a local PDF itself. */
export const LOCAL_FILES = 'file:///*';

/** Chrome: a local file whose name says PDF (only the reader can read it, with `file:///*`). */
export function isLocalPdf(url: string | undefined): url is string {
  return url !== undefined && /^file:/i.test(url) && looksLikePdfUrl(url);
}

/**
 * Chrome, called synchronously in the toolbar-click or shortcut listener, before any await:
 * permissions.request needs the user gesture, which does not survive an await. Asks for local
 * files only when the tab is a local PDF; Chrome answers at once, without a prompt, when the
 * permission is already granted.
 *
 * Resolves to true (granted), false (the user said no) or null (Chrome refused to ask, e.g. no
 * gesture: the reader then offers its button). Returns null when nothing needs asking.
 */
export function requestLocalPdfAccess(url: string | undefined): Promise<boolean | null> | null {
  if (!isLocalPdf(url)) return null;
  try {
    return chrome.permissions.request({ origins: [LOCAL_FILES] }).then(
      (granted) => granted,
      () => null,
    );
  } catch {
    return Promise.resolve(null);
  }
}

/**
 * Chrome: the reader address for a local PDF. The tab cannot read its own file:// URL, so there is
 * nothing to copy out of it; the reader reads the file (or explains what is missing). After a "no"
 * in the prompt the reader explains and offers the file picker instead of asking again.
 */
export function localPdfReaderUrl(base: string, url: string, answer: boolean | null): string {
  return readerUrl(base, { src: url, denied: answer === false });
}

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
