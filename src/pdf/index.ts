/**
 * PDF reader page (pdf.html): gets the PDF's bytes, extracts its text with the bundled pdf.js,
 * lays it out as plain paragraphs, then starts the normal content script on this page, so the
 * player, highlighting, seeking and paragraph navigation are exactly the same as on a web page.
 *
 * Where the bytes come from, in order:
 *   1. a handoff token (Chrome read the PDF out of the tab with activeTab; background/pdf.ts);
 *   2. fetching `src` from this page, which works when the server allows it or when the user has
 *      granted Read Sparrow that one site (optional host permission, asked here with a button);
 *   3. a file the user chooses or drops (local files, and anything the first two cannot reach).
 *
 * Privacy and safety: the bytes and the text stay in this page and the pdf.js worker. Text is put
 * into the DOM with textContent only. pdf.js runs with fonts, XFA and scripting off and no URLs
 * for remote resources, so it never fetches anything; the extension CSP forbids eval anyway.
 */

import { GlobalWorkerOptions, getDocument, type PDFDocumentLoadingTask } from 'pdfjs-dist';
import { PRODUCT_NAME } from '../shared/brand';
import { BROWSER_NAME } from '../shared/platform';
import { takePdf } from '../shared/pdf-handoff';
import { parseReaderParams, pdfDisplayName } from '../shared/pdf-reader';
import { paragraphsFromTextContent } from './layout';

GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('pdfjs/pdf.worker.min.mjs');

const statusEl = document.getElementById('status') as HTMLElement;
const nameEl = document.getElementById('doc-name') as HTMLElement;
const docEl = document.getElementById('document') as HTMLElement;
const allowButton = document.getElementById('allow') as HTMLButtonElement;
const playButton = document.getElementById('play') as HTMLButtonElement;
const chooser = document.getElementById('choose') as HTMLInputElement;

/** The open document's loading task; destroying it frees the document and stops the worker. */
let current: PDFDocumentLoadingTask | null = null;
let busy = false;

function setStatus(text: string, kind: 'info' | 'error' = 'info'): void {
  statusEl.textContent = text;
  statusEl.dataset['kind'] = kind;
}

function setName(name: string): void {
  nameEl.textContent = name;
  document.title = `${name} · ${PRODUCT_NAME}`;
}

class ReaderError extends Error {}

// --- getting the bytes ---------------------------------------------------------------------

function originPattern(src: string): string | null {
  try {
    const url = new URL(src);
    return url.protocol === 'http:' || url.protocol === 'https:' ? `${url.protocol}//${url.hostname}/*` : null;
  } catch {
    return null;
  }
}

async function fetchPdf(src: string): Promise<Uint8Array> {
  const response = await fetch(src, { credentials: 'include' });
  if (!response.ok) throw new ReaderError(`The PDF could not be downloaded (HTTP ${response.status}).`);
  return new Uint8Array(await response.arrayBuffer());
}

/** Fetches `src`, asking for that one site's permission first when the browser requires it. */
async function bytesFromUrl(src: string): Promise<Uint8Array | null> {
  const pattern = originPattern(src);
  if (pattern === null) {
    // file:// (and anything else) cannot be fetched by an extension page.
    setStatus(
      `${BROWSER_NAME} doesn't let extensions open local files directly. Choose the file with “Open a PDF file” (it stays on this computer).`,
    );
    return null;
  }
  try {
    return await fetchPdf(src);
  } catch (error) {
    if (error instanceof ReaderError) throw error;
    if (await chrome.permissions.contains({ origins: [pattern] })) {
      throw new ReaderError('The PDF could not be downloaded. Check the connection, or save the file and open it here.');
    }
  }
  // Not allowed yet: the user grants just this site, with a click (permissions.request needs one).
  const host = new URL(src).hostname;
  setStatus(`To read this PDF, allow Read Sparrow to download files from ${host}. Nothing is sent anywhere.`);
  allowButton.hidden = false;
  allowButton.textContent = `Allow ${host}`;
  return new Promise((resolve, reject) => {
    allowButton.onclick = () => {
      void chrome.permissions.request({ origins: [pattern] }).then(
        async (granted) => {
          if (!granted) {
            setStatus('Permission not given. You can still save the PDF and open it with “Open a PDF file”.');
            return;
          }
          allowButton.hidden = true;
          setStatus('Downloading the PDF…');
          try {
            resolve(await fetchPdf(src));
          } catch (error) {
            reject(error instanceof Error ? error : new Error(String(error)));
          }
        },
        (error: unknown) => reject(error instanceof Error ? error : new Error(String(error))),
      );
    };
  });
}

// --- extraction ----------------------------------------------------------------------------

function appendPage(pageNumber: number, paragraphs: ReturnType<typeof paragraphsFromTextContent>): void {
  const section = document.createElement('section');
  section.className = 'reader-page';
  section.dataset['page'] = String(pageNumber);
  section.setAttribute('aria-label', `Page ${pageNumber}`);
  for (const paragraph of paragraphs) {
    const element = document.createElement(paragraph.heading ? 'h2' : 'p');
    element.textContent = paragraph.text;
    section.append(element);
  }
  docEl.append(section);
}

function describeLoadError(error: unknown): string {
  const name = (error as { name?: string } | null)?.name ?? '';
  if (name === 'PasswordException') return 'This PDF is password-protected. Read Sparrow cannot open protected PDFs yet.';
  if (name === 'InvalidPDFException') return "This file isn't a valid PDF.";
  if (error instanceof ReaderError) return error.message;
  return 'The PDF could not be read.';
}

async function extract(bytes: Uint8Array): Promise<number> {
  const task = getDocument({
    data: bytes,
    // Text only: no font loading, no XFA, no scripting, no remote resources, quiet console.
    disableFontFace: true,
    useSystemFonts: false,
    enableXfa: false,
    isOffscreenCanvasSupported: false,
    verbosity: 0,
  });
  current = task;
  const pdf = await task.promise;
  try {
    const metadata = await pdf.getMetadata().catch(() => null);
    const info = (metadata?.info ?? {}) as { Title?: unknown; Language?: unknown };
    if (typeof info.Title === 'string' && info.Title.trim() !== '') setName(info.Title.trim());
    if (typeof info.Language === 'string' && /^(en|es)\b/i.test(info.Language)) docEl.lang = info.Language;

    document.getElementById('empty')?.remove();
    docEl.replaceChildren();
    let paragraphs = 0;
    const empty: number[] = [];
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      setStatus(`Preparing page ${pageNumber} of ${pdf.numPages}…`);
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      const laidOut = paragraphsFromTextContent(content.items);
      page.cleanup();
      if (laidOut.length === 0) empty.push(pageNumber);
      else appendPage(pageNumber, laidOut);
      paragraphs += laidOut.length;
    }
    if (paragraphs === 0) {
      throw new ReaderError(
        'This PDF has no text to read. It is probably a scanned image; Read Sparrow does not do text recognition (OCR).',
      );
    }
    const skipped = empty.length === 0 ? '' : ` ${describeSkipped(empty)} no text (images only) and ${empty.length === 1 ? 'is' : 'are'} skipped.`;
    setStatus(`${pdf.numPages} ${pdf.numPages === 1 ? 'page' : 'pages'}.${skipped}`);
    return paragraphs;
  } finally {
    // The text is in the DOM now; free the parsed document and stop the worker.
    current = null;
    await task.destroy();
  }
}

function describeSkipped(pages: number[]): string {
  if (pages.length === 1) return `Page ${pages[0]} has`;
  const shown = pages.slice(0, 5).join(', ');
  return `Pages ${shown}${pages.length > 5 ? '…' : ''} have`;
}

// --- reading -------------------------------------------------------------------------------

/** The content script's per-window API (src/content/index.ts). */
interface InjectedApi {
  handleAction(): void;
  stop(): void;
}

function injectedApi(): InjectedApi | undefined {
  return (window as unknown as { __readSparrow?: InjectedApi }).__readSparrow;
}

function startReading(): void {
  const api = injectedApi();
  if (api !== undefined) {
    api.handleAction();
    return;
  }
  // First time: load the content script into this page; it starts a session at once.
  const script = document.createElement('script');
  script.src = 'content.js';
  document.body.append(script);
}

async function open(load: () => Promise<Uint8Array | null>, name: string): Promise<void> {
  if (busy) return;
  busy = true;
  allowButton.hidden = true;
  playButton.hidden = true;
  setName(name);
  try {
    setStatus('Opening the PDF…');
    const bytes = await load();
    if (bytes === null) return;
    await extract(bytes);
    playButton.hidden = false;
    startReading();
  } catch (error) {
    setStatus(describeLoadError(error), 'error');
  } finally {
    busy = false;
  }
}

function openFile(file: File): void {
  if (file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name)) {
    setStatus('That file is not a PDF.', 'error');
    return;
  }
  // Reading another document replaces this one: stop the current session first.
  injectedApi()?.stop();
  void open(async () => new Uint8Array(await file.arrayBuffer()), file.name);
}

function main(): void {
  playButton.addEventListener('click', startReading);
  chooser.addEventListener('change', () => {
    const file = chooser.files?.[0];
    if (file !== undefined) openFile(file);
    chooser.value = '';
  });
  document.addEventListener('dragover', (event) => {
    if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
  });
  document.addEventListener('drop', (event) => {
    const file = event.dataTransfer?.files[0];
    if (file === undefined) return;
    event.preventDefault();
    openFile(file);
  });
  window.addEventListener('pagehide', () => {
    void current?.destroy();
  });

  const { src, token } = parseReaderParams(location.search);
  if (src === null) return;
  void open(async () => {
    if (token !== null) {
      const handed = await takePdf(token).catch(() => null);
      if (handed !== null) return handed.bytes;
    }
    return bytesFromUrl(src);
  }, pdfDisplayName(src));
}

main();
