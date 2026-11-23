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
 * Adopts `css` on `document.adoptedStyleSheets` and returns a handle to update/remove it. If the
 * environment lacks constructable stylesheets the handle is inert and `available` is false.
 */
export function adoptDocumentStyles(document: Document, css: string): AdoptedStyles {
  const Ctor = styleSheetConstructor(document);
  if (Ctor === null) {
    return { update: () => {}, remove: () => {}, available: false };
  }

  let sheet: CSSStyleSheet;
  try {
    sheet = new Ctor();
    sheet.replaceSync(css);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  } catch {
    return { update: () => {}, remove: () => {}, available: false };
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
    remove(): void {
      try {
        document.adoptedStyleSheets = document.adoptedStyleSheets.filter(
          (candidate) => candidate !== sheet,
        );
      } catch {
        // Document is going away; nothing left to clean up.
      }
    },
  };
}
