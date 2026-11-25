/**
 * Page view for the PDF reader: every page is drawn by pdf.js on a canvas (fonts, images and
 * layout exactly as in the file) with pdf.js's transparent text layer on top. The text-layer spans
 * are regrouped into one `<p>`/`<h2>` per laid-out paragraph (`display: contents`, so nothing moves
 * on screen), which is what the content script reads, highlights and seeks in.
 *
 * Text layers are built for every page up front (the content script needs all the text before it
 * starts). Canvases are drawn only near the viewport and released when they scroll far away, so a
 * long document never holds more than a few page bitmaps.
 *
 * DOM stability: after `buildPage` returns, nothing here adds, moves or removes nodes inside a page
 * (canvas drawing only changes the canvas's size attributes and pixels; zoom is one CSS variable),
 * so the content script's live ranges stay valid for the whole session.
 */

import {
  AnnotationMode,
  OPS,
  RenderingCancelledException,
  TextLayer,
  type PDFDocumentProxy,
  type PDFPageProxy,
  type RenderTask,
} from 'pdfjs-dist';
import { graphicBoxes } from './graphics';
import { layoutPage, type Box, type PageLayout } from './layout';
import { arrangeTextLayer } from './text-layer';

/** CSS pixels per PDF point at 100%. */
export const CSS_UNITS = 96 / 72;
export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 4;
export const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4] as const;
/** Pages are drawn at most this many device pixels per CSS pixel. */
const MAX_PIXEL_RATIO = 2;
/** Upper bound for one page bitmap (pdf.js's own default limit). */
const MAX_CANVAS_PIXELS = 2 ** 25;

export interface PageView {
  number: number;
  page: PDFPageProxy;
  element: HTMLElement;
  canvas: HTMLCanvasElement;
  layout: PageLayout;
  /** Page size in PDF points with its rotation applied. */
  width: number;
  height: number;
  /** Device pixels per PDF point the canvas currently holds, 0 when blank. */
  drawnAt: number;
  task: RenderTask | null;
  /** pdf.js could not draw this page (broken content); it is not retried. */
  failed: boolean;
  /** pdf.js stopped making text spans (its per-page limit), so part of the text is not read. */
  truncated: boolean;
  /** Kept to lay the page out again once running heads are known (`relayout`). */
  items: readonly unknown[];
  graphics: Box[];
  viewBox: Box;
  textLayer: HTMLElement;
  divs: HTMLElement[];
}

/** Builds one page: sized placeholder, blank canvas, and the arranged text layer. */
export async function buildPage(pdf: PDFDocumentProxy, number: number): Promise<PageView> {
  const page = await pdf.getPage(number);
  // Marked content tells which text a tagged PDF marks as an Artifact (running heads, page
  // numbers, decoration); the operator list gives the boxes of figures.
  const content = await page.getTextContent({ includeMarkedContent: true });
  // Without annotations: their appearance streams reset the transform in ways the box tracker
  // doesn't follow, and form fields or stamps are not figures.
  const graphics = await page
    .getOperatorList({ annotationMode: AnnotationMode.DISABLE })
    .then((list) => graphicBoxes(list.fnArray, list.argsArray, OPS))
    .catch(() => []);
  const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = page.view;
  const viewBox: Box = { x0, y0, x1, y1 };
  const layout = layoutPage(content.items, { page: viewBox, graphics });
  const { width, height } = page.getViewport({ scale: 1 });

  const element = document.createElement('section');
  element.className = 'reader-page';
  element.dataset['page'] = String(number);
  element.setAttribute('aria-label', `Page ${number}`);
  element.style.setProperty('--page-width', `${width}px`);
  element.style.setProperty('--page-height', `${height}px`);

  const canvas = document.createElement('canvas');
  canvas.width = 0;
  canvas.height = 0;
  canvas.setAttribute('aria-hidden', 'true');

  const textLayer = document.createElement('div');
  textLayer.className = 'textLayer';
  element.append(canvas, textLayer);

  // The text layer's geometry is in percent of the page and font sizes follow
  // --total-scale-factor, so it is built once and survives every zoom.
  const builder = new TextLayer({
    textContentSource: content,
    container: textLayer,
    viewport: page.getViewport({ scale: CSS_UNITS }),
  });
  await builder.render();
  // textDivs[i] must be text run i: pdf.js makes one span per item with a `str`, unless it hit
  // its per-page span limit. Runs past the limit have no span and are left out of reading.
  const runs = content.items.filter((item) => 'str' in item).length;
  const truncated = builder.textDivs.length < runs;
  arrangeTextLayer(textLayer, builder.textDivs, layout);
  // Drop the operator list pdf.js cached for this page; drawing builds its own when needed. (A
  // no-op while the page is being drawn.)
  page.cleanup();

  return {
    number,
    page,
    element,
    canvas,
    layout,
    width,
    height,
    drawnAt: 0,
    task: null,
    failed: false,
    truncated,
    items: content.items,
    graphics,
    viewBox,
    textLayer,
    divs: builder.textDivs,
  };
}

/**
 * Lays a built page out again with the document's running heads left out. Only before reading
 * starts: it moves spans between wrappers.
 */
export function relayout(view: PageView, runningHeads: ReadonlySet<string>): void {
  if (!view.layout.edgeSignatures.some((signature) => runningHeads.has(signature))) return;
  view.layout = layoutPage(view.items, { page: view.viewBox, graphics: view.graphics, runningHeads });
  arrangeTextLayer(view.textLayer, view.divs, view.layout);
}

/** Releases pdf.js's measuring canvases once every text layer is built. */
export function textLayersDone(): void {
  TextLayer.cleanup();
}

/** The zoom that fits the widest page into `available` CSS pixels. */
export function fitWidthZoom(available: number, widestPage: number): number {
  if (!(available > 0) || !(widestPage > 0)) return 1;
  return clampZoom(available / (widestPage * CSS_UNITS));
}

export function clampZoom(zoom: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(zoom * 100) / 100));
}

/** Next step up (+1) or down (-1) from `zoom` in `ZOOM_STEPS`. */
export function stepZoom(zoom: number, direction: 1 | -1): number {
  if (direction > 0) return ZOOM_STEPS.find((step) => step > zoom + 0.001) ?? MAX_ZOOM;
  return [...ZOOM_STEPS].reverse().find((step) => step < zoom - 0.001) ?? MIN_ZOOM;
}

/** Device pixels per CSS pixel for a page bitmap, capped so one page stays under the limit. */
export function canvasPixelRatio(cssWidth: number, cssHeight: number, devicePixelRatio: number): number {
  let ratio = Math.min(MAX_PIXEL_RATIO, Math.max(1, devicePixelRatio || 1));
  const pixels = cssWidth * cssHeight * ratio * ratio;
  if (pixels > MAX_CANVAS_PIXELS) ratio = Math.sqrt(MAX_CANVAS_PIXELS / (cssWidth * cssHeight));
  return ratio;
}

/**
 * Draws pages near the viewport, one at a time, and blanks the ones that scrolled far away.
 * `zoom` is read on every draw, so after a zoom change `refresh()` redraws what is visible.
 */
export class CanvasScheduler {
  private readonly views: PageView[] = [];
  private readonly byElement = new Map<Element, PageView>();
  private readonly zoom: () => number;
  private readonly visible = new Set<PageView>();
  private readonly observer: IntersectionObserver;
  private running = false;
  private destroyed = false;

  constructor(zoom: () => number) {
    this.zoom = zoom;
    // One screen of margin above and below: the next page is usually ready before it shows.
    this.observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const view = this.byElement.get(entry.target);
          if (view === undefined) continue;
          if (entry.isIntersecting) this.visible.add(view);
          else {
            this.visible.delete(view);
            release(view);
          }
        }
        this.pump();
      },
      { rootMargin: '100% 0px' },
    );
  }

  /** Starts watching a page (pages are added while the document is still being prepared). */
  add(view: PageView): void {
    if (this.destroyed) return;
    this.views.push(view);
    this.byElement.set(view.element, view);
    this.observer.observe(view.element);
  }

  /** Redraws visible pages whose bitmap no longer matches the zoom or the screen. */
  refresh(): void {
    this.pump();
  }

  destroy(): void {
    this.destroyed = true;
    this.observer.disconnect();
    for (const view of this.views) release(view);
  }

  private target(view: PageView): number {
    const scale = this.zoom() * CSS_UNITS;
    return scale * canvasPixelRatio(view.width * scale, view.height * scale, window.devicePixelRatio);
  }

  private next(): PageView | null {
    const middle = window.innerHeight / 2;
    let best: PageView | null = null;
    let bestDistance = Infinity;
    for (const view of this.visible) {
      if (view.failed || Math.abs(view.drawnAt - this.target(view)) < 1e-6) continue;
      const rect = view.element.getBoundingClientRect();
      const distance = Math.abs((rect.top + rect.bottom) / 2 - middle);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = view;
      }
    }
    return best;
  }

  private pump(): void {
    if (this.running || this.destroyed) return;
    const view = this.next();
    if (view === null) return;
    this.running = true;
    void this.draw(view).finally(() => {
      this.running = false;
      this.pump();
    });
  }

  private async draw(view: PageView): Promise<void> {
    const pixelsPerPoint = this.target(view);
    const viewport = view.page.getViewport({ scale: pixelsPerPoint });
    // Draw into a spare canvas and copy, so the visible page never flashes blank on a zoom.
    const spare = document.createElement('canvas');
    spare.width = Math.max(1, Math.floor(viewport.width));
    spare.height = Math.max(1, Math.floor(viewport.height));
    const task = view.page.render({ canvas: spare, viewport });
    view.task = task;
    try {
      await task.promise;
      if (this.destroyed || !this.visible.has(view)) return;
      view.canvas.width = spare.width;
      view.canvas.height = spare.height;
      view.canvas.getContext('2d')?.drawImage(spare, 0, 0);
      view.drawnAt = pixelsPerPoint;
      view.page.cleanup();
    } catch (error) {
      // Cancelled (scrolled away, zoomed, closed): drawn again when needed. Anything else is a
      // page pdf.js cannot draw; retrying would loop, so it stays blank (its text still reads).
      if (!(error instanceof RenderingCancelledException)) view.failed = true;
    } finally {
      if (view.task === task) view.task = null;
      // Free the spare bitmap at once (up to 128 MB), whatever happened.
      spare.width = 0;
      spare.height = 0;
    }
  }
}

function release(view: PageView): void {
  view.task?.cancel();
  view.task = null;
  if (view.drawnAt === 0) return;
  view.canvas.width = 0;
  view.canvas.height = 0;
  view.drawnAt = 0;
}
