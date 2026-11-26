/**
 * PDF reader page (pdf.html): gets the PDF's bytes, shows the pages with the bundled pdf.js as they
 * look in the file (canvas + transparent text layer, `viewer.ts`), then starts the normal content
 * script on this page, so the player, highlighting (on the page itself), seeking and paragraph
 * navigation are exactly the same as on a web page.
 *
 * Where the bytes come from, in order:
 *   1. a handoff token (Chrome read the PDF out of the tab with activeTab; background/pdf.ts);
 *   2. fetching `src` from this page, which works when the server allows it or when the user has
 *      granted Read Sparrow that one site (optional host permission, asked here with a button);
 *      in Chrome also a local file:// PDF, once the user allows local files (`file:///*`);
 *   3. a file the user chooses or drops (anything the first two cannot reach).
 *
 * Privacy and safety: the bytes and the text stay in this page and the pdf.js worker. Text is put
 * into the DOM with textContent only (pdf.js's text layer). pdf.js runs with XFA and scripting off;
 * its standard fonts, image decoders (WebAssembly) and color profile are files inside the extension,
 * so it never fetches anything remote. Embedded fonts are loaded from the PDF's own bytes.
 */

import { GlobalWorkerOptions, getDocument, type PDFDocumentLoadingTask } from 'pdfjs-dist';
import { PRODUCT_NAME } from '../shared/brand';
import { BROWSER_NAME } from '../shared/platform';
import { takePdf } from '../shared/pdf-handoff';
import { parseReaderParams, pdfDisplayName } from '../shared/pdf-reader';
import { detectTextLanguage } from '../content/text/language';
import { runningHeadSignatures } from './layout';
import {
  CSS_UNITS,
  CanvasScheduler,
  buildPage,
  clampZoom,
  fitWidthZoom,
  relayout,
  stepZoom,
  textLayersDone,
  type PageView,
} from './viewer';

GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('pdfjs/pdf.worker.min.mjs');

const statusEl = document.getElementById('status') as HTMLElement;
const nameEl = document.getElementById('doc-name') as HTMLElement;
const docEl = document.getElementById('document') as HTMLElement;
const allowButton = document.getElementById('allow') as HTMLButtonElement;
const playButton = document.getElementById('play') as HTMLButtonElement;
const chooser = document.getElementById('choose') as HTMLInputElement;
const zoomBar = document.getElementById('zoom') as HTMLElement;
const zoomOut = document.getElementById('zoom-out') as HTMLButtonElement;
const zoomIn = document.getElementById('zoom-in') as HTMLButtonElement;
const zoomFit = document.getElementById('zoom-fit') as HTMLButtonElement;
const zoomLevel = document.getElementById('zoom-level') as HTMLElement;

/** The open document's loading task; destroying it frees the document and stops the worker. */
let current: PDFDocumentLoadingTask | null = null;
let views: PageView[] = [];
let scheduler: CanvasScheduler | null = null;
/** 'fit' follows the window width; a number is a fixed zoom (1 = 100%). */
let zoomMode: 'fit' | number = 'fit';
let zoom = 1;
/** Widest page so far, in PDF points (for fit width). */
let widest = 0;
/** Incremented by every open; a build that sees a newer value stops (the user opened another file). */
let generation = 0;

function setStatus(text: string, kind: 'info' | 'error' = 'info'): void {
  statusEl.textContent = text;
  statusEl.dataset['kind'] = kind;
}

function setName(name: string): void {
  nameEl.textContent = name;
  document.title = `${name} · ${PRODUCT_NAME}`;
}

class ReaderError extends Error {}
/** The document being opened was replaced by a newer open; not an error to show. */
class Superseded extends Error {}

// --- getting the bytes ---------------------------------------------------------------------

/** Chrome: local files need the optional `file:///*` permission and "Allow access to file URLs". */
const LOCAL_FILES = 'file:///*';

/** The optional host permission that lets this page fetch `src`, or null when none can. */
function permissionPattern(src: string): string | null {
  try {
    const url = new URL(src);
    if (url.protocol === 'http:' || url.protocol === 'https:') return `${url.protocol}//${url.hostname}/*`;
    if (__BROWSER__ === 'chrome' && url.protocol === 'file:') return LOCAL_FILES;
    return null;
  } catch {
    return null;
  }
}

async function fetchPdf(src: string): Promise<Uint8Array> {
  const response = await fetch(src, { credentials: 'include' });
  if (!response.ok) throw new ReaderError(`The PDF could not be downloaded (HTTP ${response.status}).`);
  return new Uint8Array(await response.arrayBuffer());
}

const FILE_ACCESS_OFF =
  'Chrome could not open this local file. Turn on “Allow access to file URLs” for Read Sparrow (Manage extension), or choose the file with “Open a PDF file”.';

/**
 * Fetches `src`, asking for that one site's permission first when the browser requires it. Local
 * files (Chrome): the PDF tab cannot fetch its own file:// URL, so the toolbar click lands here
 * without bytes; this page reads the file once the user allows local files (one time).
 */
async function bytesFromUrl(src: string): Promise<Uint8Array | null> {
  const pattern = permissionPattern(src);
  if (pattern === null) {
    // Firefox file:// (and anything else) cannot be fetched by an extension page.
    setStatus(
      `${BROWSER_NAME} doesn't let extensions open local files directly. Choose the file with “Open a PDF file” (it stays on this computer).`,
    );
    return null;
  }
  const local = pattern === LOCAL_FILES;
  try {
    return await fetchPdf(src);
  } catch (error) {
    if (error instanceof ReaderError) throw error;
    if (await chrome.permissions.contains({ origins: [pattern] })) {
      throw new ReaderError(
        local ? FILE_ACCESS_OFF : 'The PDF could not be downloaded. Check the connection, or save the file and open it here.',
      );
    }
  }
  // Not allowed yet: the user grants just this site (or local files), with a click
  // (permissions.request needs one).
  const host = local ? null : new URL(src).hostname;
  setStatus(
    host === null
      ? 'To read this PDF, allow Read Sparrow to open local files. The file stays on this computer.'
      : `To read this PDF, allow Read Sparrow to download files from ${host}. Nothing is sent anywhere.`,
  );
  allowButton.hidden = false;
  allowButton.textContent = host === null ? 'Allow local files' : `Allow ${host}`;
  return new Promise((resolve, reject) => {
    allowButton.onclick = () => {
      void chrome.permissions.request({ origins: [pattern] }).then(
        async (granted) => {
          if (!granted) {
            setStatus(
              local
                ? 'Permission not given. You can still open the file with “Open a PDF file”.'
                : 'Permission not given. You can still save the PDF and open it with “Open a PDF file”.',
            );
            return;
          }
          allowButton.hidden = true;
          setStatus(local ? 'Opening the PDF…' : 'Downloading the PDF…');
          try {
            resolve(await fetchPdf(src));
          } catch (error) {
            if (local && !(error instanceof ReaderError)) reject(new ReaderError(FILE_ACCESS_OFF));
            else reject(error instanceof Error ? error : new Error(String(error)));
          }
        },
        (error: unknown) => reject(error instanceof Error ? error : new Error(String(error))),
      );
    };
  });
}

// --- showing the document -----------------------------------------------------------------

function describeLoadError(error: unknown): string {
  const name = (error as { name?: string } | null)?.name ?? '';
  if (name === 'PasswordException') return 'This PDF is password-protected. Read Sparrow cannot open protected PDFs yet.';
  if (name === 'InvalidPDFException') return "This file isn't a valid PDF.";
  if (error instanceof ReaderError) return error.message;
  return 'The PDF could not be read.';
}

/** Closes the open document: stops drawing, frees pdf.js's memory and its worker. */
async function closeDocument(): Promise<void> {
  scheduler?.destroy();
  scheduler = null;
  views = [];
  widest = 0;
  const task = current;
  current = null;
  await task?.destroy();
}

function availableWidth(): number {
  const style = getComputedStyle(docEl);
  return docEl.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
}

/** Applies the zoom: one CSS variable for the layout, then redraws the visible canvases. */
function applyZoom(): void {
  const next = zoomMode === 'fit' ? fitWidthZoom(availableWidth(), widest) : clampZoom(zoomMode);
  // Keep the page at the middle of the window where it was.
  const anchor = middlePage();
  zoom = next;
  docEl.style.setProperty('--total-scale-factor', String(zoom * CSS_UNITS));
  zoomLevel.textContent = `${Math.round(zoom * 100)}%`;
  zoomFit.setAttribute('aria-pressed', String(zoomMode === 'fit'));
  if (anchor !== null) {
    const rect = anchor.view.element.getBoundingClientRect();
    window.scrollBy({ top: rect.top + rect.height * anchor.fraction - window.innerHeight / 2, behavior: 'instant' });
  }
  scheduler?.refresh();
}

/** The page under the middle of the window (binary search: pages are stacked in order). */
function middlePage(): { view: PageView; fraction: number } | null {
  const middle = window.innerHeight / 2;
  let low = 0;
  let high = views.length - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    const rect = (views[mid] as PageView).element.getBoundingClientRect();
    if (rect.bottom < middle) low = mid + 1;
    else high = mid;
  }
  const view = views[low];
  if (view === undefined) return null;
  const rect = view.element.getBoundingClientRect();
  if (rect.height <= 0) return null;
  return { view, fraction: Math.min(1, Math.max(0, (middle - rect.top) / rect.height)) };
}

function setZoom(mode: 'fit' | number): void {
  zoomMode = mode;
  applyZoom();
}

/**
 * Parses `bytes` and, only once that worked, replaces the open document with it. The pages stay
 * on screen when the PDF has no text (the error explains why it cannot be read); any other failure
 * after the old document was replaced closes the new one too.
 */
async function show(bytes: Uint8Array, mine: number): Promise<void> {
  const task = getDocument({
    data: bytes,
    // Everything pdf.js needs to draw the file faithfully comes from the extension itself:
    // standard fonts for PDFs that don't embed theirs, WebAssembly image decoders (JPEG 2000,
    // JBIG2) and the ICC color profile. No XFA, no scripting, quiet console.
    standardFontDataUrl: chrome.runtime.getURL('pdfjs/standard_fonts/'),
    wasmUrl: chrome.runtime.getURL('pdfjs/wasm/'),
    iccUrl: chrome.runtime.getURL('pdfjs/iccs/'),
    enableXfa: false,
    verbosity: 0,
  });
  let pdf;
  try {
    pdf = await task.promise;
    if (mine !== generation) throw new Superseded();
  } catch (error) {
    // Invalid, protected or replaced: the open document (if any) stays as it was.
    await task.destroy();
    throw error;
  }

  await closeDocument();
  current = task;
  try {
    const metadata = await pdf.getMetadata().catch(() => null);
    const info = (metadata?.info ?? {}) as { Title?: unknown; Language?: unknown };
    // Some writers store a placeholder ("about:blank", "Untitled"); the file name is better then.
    if (typeof info.Title === 'string' && !/^\s*(?:about:|untitled\b|$)/i.test(info.Title)) setName(info.Title.trim());
    docEl.removeAttribute('lang');
    if (typeof info.Language === 'string' && /^(en|es)\b/i.test(info.Language)) docEl.lang = info.Language;

    document.getElementById('empty')?.remove();
    docEl.replaceChildren();
    zoomBar.hidden = false;
    const declared = typeof info.Language === 'string' && /^(en|es)\b/i.test(info.Language);
    let paragraphs = 0;
    let readableParagraphs = 0;
    const empty: number[] = [];
    const truncated: number[] = [];
    const built: PageView[] = [];
    views = built;
    const pages = new CanvasScheduler(() => zoom);
    scheduler = pages;
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      setStatus(`Preparing page ${pageNumber} of ${pdf.numPages}…`);
      const view = await buildPage(pdf, pageNumber);
      if (mine !== generation) throw new Superseded();
      built.push(view);
      docEl.append(view.element);
      // Fit width follows the widest page seen so far, then once more for the whole document.
      if (view.width > widest || pageNumber === 1) {
        widest = Math.max(widest, view.width);
        applyZoom();
      }
      pages.add(view);
    }
    textLayersDone();
    // Running heads and feet repeat across pages, so they are only known now.
    const runningHeads = runningHeadSignatures(built.map((view) => view.layout.edgeSignatures));
    for (const view of built) {
      if (runningHeads.size > 0) relayout(view, runningHeads);
      const readable = view.layout.paragraphs.filter((paragraph) => paragraph.foreign !== true).length;
      if (view.layout.paragraphs.length === 0) empty.push(view.number);
      if (view.truncated) truncated.push(view.number);
      paragraphs += view.layout.paragraphs.length;
      readableParagraphs += readable;
    }

    if (paragraphs === 0) {
      throw new ReaderError(
        'This PDF has no text to read. It is probably a scanned image; Read Sparrow does not do text recognition (OCR).',
      );
    }
    if (readableParagraphs === 0 || (!declared && isUnsupportedLanguage(built))) {
      throw new ReaderError(
        "This PDF seems to be in a language Read Sparrow can't read yet. It reads English and Spanish.",
      );
    }
    const skipped = empty.length === 0 ? '' : ` ${describePages(empty)} no text (images only) and ${empty.length === 1 ? 'is' : 'are'} skipped.`;
    const partial =
      truncated.length === 0 ? '' : ` ${describePages(truncated)} too much text to show in full; the rest of ${truncated.length === 1 ? 'it' : 'them'} is not read.`;
    setStatus(`${pdf.numPages} ${pdf.numPages === 1 ? 'page' : 'pages'}.${skipped}${partial}`);
  } catch (error) {
    // No text: keep the pages visible (the status says why). Anything else: close it.
    if (!(error instanceof ReaderError) && current === task) {
      await closeDocument();
      if (!(error instanceof Superseded)) docEl.replaceChildren();
    }
    throw error;
  }
}

/**
 * True when the document's text is clearly neither English nor Spanish (another script, or a clear
 * majority of French/German/Italian/Portuguese/Dutch function words). Reading it with an English or
 * Spanish voice would be gibberish, so the reader refuses instead of guessing.
 */
function isUnsupportedLanguage(pages: readonly PageView[]): boolean {
  // Spread over the whole document (a long English preface must not decide for the rest), leaving
  // out paragraphs already skipped as another script.
  const perPage = Math.max(200, Math.min(2_000, Math.floor(20_000 / Math.max(1, pages.length))));
  let sample = '';
  for (const view of pages) {
    let page = '';
    for (const paragraph of view.layout.paragraphs) {
      if (paragraph.foreign === true) continue;
      page += `${paragraph.text}\n`;
      if (page.length >= perPage) break;
    }
    sample += page.slice(0, perPage);
  }
  if (sample.split(/\s+/u).filter((word) => word.length > 0).length < 40) return false;
  const result = detectTextLanguage(sample);
  return result.lang === 'other' && result.confidence >= 0.6;
}

function describePages(pages: number[]): string {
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

/** Opens a document; a newer open (another file chosen or dropped meanwhile) wins. */
async function open(load: () => Promise<Uint8Array | null>, name: string): Promise<void> {
  generation += 1;
  const mine = generation;
  allowButton.hidden = true;
  playButton.hidden = true;
  setName(name);
  try {
    setStatus('Opening the PDF…');
    const bytes = await load();
    if (bytes === null || mine !== generation) return;
    await show(bytes, mine);
    if (mine !== generation) return;
    playButton.hidden = false;
    startReading();
  } catch (error) {
    if (error instanceof Superseded || mine !== generation) return;
    setStatus(describeLoadError(error), 'error');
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
  window.addEventListener('pagehide', (event) => {
    // Kept in the back/forward cache: everything must still work when the page comes back.
    if (event.persisted) return;
    void closeDocument();
  });
  zoomOut.addEventListener('click', () => setZoom(stepZoom(zoom, -1)));
  zoomIn.addEventListener('click', () => setZoom(stepZoom(zoom, 1)));
  zoomFit.addEventListener('click', () => setZoom('fit'));
  let resizeTimer: ReturnType<typeof setTimeout> | undefined;
  // Window resizes and browser zoom (which changes devicePixelRatio) both fire resize.
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (views.length > 0) applyZoom();
    }, 150);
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
