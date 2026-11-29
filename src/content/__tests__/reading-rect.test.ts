import { describe, expect, it } from 'vitest';
import { readingRect } from '../session';

function fakeRange(bounding: Partial<DOMRect>, first: Partial<DOMRect> | null): Range {
  return {
    startContainer: { ownerDocument: null },
    getBoundingClientRect: () => bounding as DOMRect,
    getClientRects: () => (first === null ? [] : [first]) as unknown as DOMRectList,
  } as unknown as Range;
}

describe('readingRect', () => {
  it('uses the bounding box of an ordinary sentence', () => {
    const bounding = { top: 100, bottom: 160, height: 60 };
    expect(readingRect(fakeRange(bounding, { top: 100, bottom: 120, height: 20 }), 800)).toBe(bounding);
  });

  it('uses the first line of a sentence that spans two PDF columns', () => {
    const first = { top: 700, bottom: 720, height: 20 };
    expect(readingRect(fakeRange({ top: 80, bottom: 720, height: 640 }, first), 800)).toBe(first);
  });
});
