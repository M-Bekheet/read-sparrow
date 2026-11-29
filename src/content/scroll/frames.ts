/**
 * Geometry for text inside same-origin frames (text/embedded.ts): a range's client rect is relative
 * to its own frame's viewport, while auto-scroll and "on screen" work in the page's viewport.
 */

/** Nesting deeper than this is not followed (a guard, not a real-world limit). */
const MAX_FRAME_DEPTH = 16;

function frameElementOf(document: Document): Element | null {
  try {
    return document.defaultView?.frameElement ?? null;
  } catch {
    // A cross-origin parent: nothing above can be measured.
    return null;
  }
}

/**
 * Where the viewport of `document` (a same-origin frame's document) starts in the top page's
 * viewport, through every level of nesting: each frame's border box plus its border and padding.
 * Zero for the page itself, and for anything the content script cannot look into.
 */
export function frameOffset(document: Document | null): { left: number; top: number } {
  let left = 0;
  let top = 0;
  let current = document;
  for (let depth = 0; current !== null && depth < MAX_FRAME_DEPTH; depth += 1) {
    const frame = frameElementOf(current);
    if (frame === null) break;
    const box = frame.getBoundingClientRect();
    let paddingLeft = 0;
    let paddingTop = 0;
    try {
      const style = frame.ownerDocument.defaultView?.getComputedStyle(frame);
      paddingLeft = Number.parseFloat(style?.paddingLeft ?? '') || 0;
      paddingTop = Number.parseFloat(style?.paddingTop ?? '') || 0;
    } catch {
      // No computed style (detached frame): the border box is close enough.
    }
    left += box.left + frame.clientLeft + paddingLeft;
    top += box.top + frame.clientTop + paddingTop;
    current = frame.ownerDocument;
  }
  return { left, top };
}

/** The vertical extent of `rect`, measured in `document`'s viewport, in the top page's viewport. */
export function inTopViewport(rect: { top: number; bottom: number }, document: Document | null): { top: number; bottom: number } {
  const offset = frameOffset(document);
  if (offset.top === 0) return rect;
  return { top: rect.top + offset.top, bottom: rect.bottom + offset.top };
}
