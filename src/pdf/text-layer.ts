/**
 * Regrouping of pdf.js's text layer into paragraph elements (no pdf.js import, so it is unit-tested
 * in happy-dom together with the content script's extractor).
 */

import type { PageLayout } from './layout';

/**
 * Moves pdf.js's text-layer spans (`divs[i]` is text run `i`) into paragraph elements in reading
 * order, with the layout's separators as text nodes between them. Every span ends up in exactly one
 * wrapper; runs that are not read (page numbers, paragraphs in another script, anything the
 * layout did not claim) go into an `aria-hidden` wrapper so they stay selectable on the page but
 * are skipped by the extractor.
 * pdf.js's own `<br>` and marked-content wrappers are dropped.
 */
export function arrangeTextLayer(
  container: HTMLElement,
  divs: readonly HTMLElement[],
  layout: Pick<PageLayout, 'paragraphs' | 'dropped'>,
): void {
  const document = container.ownerDocument;
  const fragment = document.createDocumentFragment();
  const claimed = new Set<number>();
  for (const paragraph of layout.paragraphs) {
    if (paragraph.foreign === true) continue; // stays in the unread wrapper below
    const wrapper = document.createElement(paragraph.heading ? 'h2' : 'p');
    wrapper.className = 'markedContent';
    for (const part of paragraph.parts) {
      if (typeof part !== 'number') {
        wrapper.append(document.createTextNode(part));
        continue;
      }
      const div = divs[part];
      if (div === undefined || claimed.has(part)) continue;
      claimed.add(part);
      wrapper.append(div);
    }
    fragment.append(wrapper);
  }
  const rest = document.createElement('div');
  rest.className = 'markedContent';
  rest.setAttribute('aria-hidden', 'true');
  divs.forEach((div, index) => {
    // pdf.js never attaches the spans of empty runs.
    if (!claimed.has(index) && div.textContent !== '') rest.append(div);
  });
  if (rest.childNodes.length > 0) fragment.append(rest);
  container.replaceChildren(fragment);
}
