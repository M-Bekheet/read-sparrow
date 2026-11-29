/**
 * The `::highlight()` stylesheet and the `document.adoptedStyleSheets` plumbing.
 *
 * The stylesheet is adopted on the document (never a `<style>` element) so the highlighter adds no
 * DOM nodes, no layout and no style recalculation of the page itself. It is removed on stop.
 */

import { cssColor, type HighlightPalette } from './color';

export const SENTENCE_HIGHLIGHT = 'read-sparrow-sentence';
export const WORD_HIGHLIGHT = 'read-sparrow-word';
/** Same `Highlight` object as `WORD_HIGHLIGHT`, registered under this name for estimated mode. */
export const WORD_ESTIMATED_HIGHLIGHT = 'read-sparrow-word-estimated';

/**
 * Two visual levels (HL-1/HL-2): a soft sentence wash and a stronger word wash plus underline.
 * Estimated timing keeps only the underline, so an approximation never looks frame-accurate.
 */
export function highlightStyles(palette: HighlightPalette): string {
  const ink = cssColor(palette.ink);
  return [
    `::highlight(${SENTENCE_HIGHLIGHT}) {`,
    `  background-color: ${cssColor(palette.sentenceFill)};`,
    `}`,
    `::highlight(${WORD_HIGHLIGHT}) {`,
    `  background-color: ${cssColor(palette.wordFill)};`,
    `  text-decoration-line: underline;`,
    `  text-decoration-style: solid;`,
    `  text-decoration-color: ${ink};`,
    `  text-decoration-thickness: 0.12em;`,
    `  text-underline-offset: 0.14em;`,
    `}`,
    `::highlight(${WORD_ESTIMATED_HIGHLIGHT}) {`,
    `  background-color: transparent;`,
    `  text-decoration-line: underline;`,
    `  text-decoration-style: solid;`,
    `  text-decoration-color: ${ink};`,
    `  text-decoration-thickness: 0.1em;`,
    `  text-underline-offset: 0.14em;`,
    `}`,
  ].join('\n');
}

export interface AdoptedStyles {
  /** Replaces the rules of the already-adopted sheet (no re-adoption, no layout work). */
  update(css: string): void;
  /**
   * Adopts the sheet again if it is no longer adopted: a page (or a web component, in its shadow
   * root) may assign a new `adoptedStyleSheets` array that leaves ours out.
   */
  ensure(): void;
  remove(): void;
  /** False when the environment has no constructable stylesheets (unit tests, old browsers). */
  readonly available: boolean;
}

type StyleSheetConstructor = new () => CSSStyleSheet;

function styleSheetConstructor(document: Document): StyleSheetConstructor | null {
  const fromWindow = (document.defaultView as { CSSStyleSheet?: StyleSheetConstructor } | null)
    ?.CSSStyleSheet;
  const candidate = fromWindow ?? (globalThis as { CSSStyleSheet?: StyleSheetConstructor }).CSSStyleSheet;
  return typeof candidate === 'function' ? candidate : null;
}

/**
 * Adopts `css` on `target.adoptedStyleSheets` (the page, a same-origin frame's document, or an open
 * shadow root, whose rules do not see the document's) and returns a handle to update/remove it. If
 * the environment lacks constructable stylesheets the handle is inert and `available` is false.
 */
export function adoptDocumentStyles(target: Document | ShadowRoot, css: string): AdoptedStyles {
  // A constructed sheet can only be adopted in the document it was made for.
  const document = 'host' in target ? target.ownerDocument : target;
  const Ctor = styleSheetConstructor(document);
  if (Ctor === null) {
    return { update: () => {}, ensure: () => {}, remove: () => {}, available: false };
  }

  let sheet: CSSStyleSheet;
  try {
    sheet = new Ctor();
    sheet.replaceSync(css);
    target.adoptedStyleSheets = [...target.adoptedStyleSheets, sheet];
  } catch {
    return { update: () => {}, ensure: () => {}, remove: () => {}, available: false };
  }

  return {
    available: true,
    update(next: string): void {
      try {
        sheet.replaceSync(next);
      } catch {
        // A malformed rule must never break highlighting or playback.
      }
    },
    ensure(): void {
      try {
        if (!target.adoptedStyleSheets.includes(sheet)) target.adoptedStyleSheets = [...target.adoptedStyleSheets, sheet];
      } catch {
        // Document is going away.
      }
    },
    remove(): void {
      try {
        target.adoptedStyleSheets = target.adoptedStyleSheets.filter((candidate) => candidate !== sheet);
      } catch {
        // Document is going away; nothing left to clean up.
      }
    },
  };
}
