/**
 * Boxes of what a page draws (vector paths and images), in PDF user space, from pdf.js's operator
 * list. The layout uses them to tell figure labels (axis ticks, legends, diagram words) from text.
 * Pure: the operator codes are passed in, so it is unit-tested without pdf.js.
 */

import type { Box } from './layout';

/** The pdf.js `OPS` codes this module reads. */
export interface DrawingOps {
  save: number;
  restore: number;
  transform: number;
  constructPath: number;
  endPath: number;
  paintFormXObjectBegin: number;
  paintFormXObjectEnd: number;
  paintImageXObject: number;
  paintInlineImageXObject: number;
  paintImageMaskXObject: number;
}

type Matrix = [number, number, number, number, number, number];

function multiply(m: Matrix, n: readonly number[]): Matrix {
  const [a, b, c, d, e, f] = m;
  const [a2 = 1, b2 = 0, c2 = 0, d2 = 1, e2 = 0, f2 = 0] = n;
  return [a * a2 + c * b2, b * a2 + d * b2, a * c2 + c * d2, b * c2 + d * d2, a * e2 + c * f2 + e, b * e2 + d * f2 + f];
}

function transformBox(m: Matrix, x0: number, y0: number, x1: number, y1: number): Box {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const [x, y] of [
    [x0, y0],
    [x1, y0],
    [x0, y1],
    [x1, y1],
  ] as const) {
    xs.push(m[0] * x + m[2] * y + m[4]);
    ys.push(m[1] * x + m[3] * y + m[5]);
  }
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

/** At most this many boxes are kept (a scatter plot can draw tens of thousands of marks). */
const MAX_BOXES = 4000;

export function graphicBoxes(fnArray: ArrayLike<number>, argsArray: ArrayLike<unknown>, ops: DrawingOps): Box[] {
  const boxes: Box[] = [];
  let ctm: Matrix = [1, 0, 0, 1, 0, 0];
  const stack: Matrix[] = [];
  for (let index = 0; index < fnArray.length && boxes.length < MAX_BOXES; index += 1) {
    const fn = fnArray[index];
    const args = argsArray[index] as unknown[] | null | undefined;
    if (fn === ops.save) stack.push(ctm);
    else if (fn === ops.restore) ctm = stack.pop() ?? ctm;
    else if (fn === ops.transform && Array.isArray(args)) ctm = multiply(ctm, args as number[]);
    else if (fn === ops.paintFormXObjectBegin) {
      stack.push(ctm);
      const matrix = Array.isArray(args) ? args[0] : null;
      if (Array.isArray(matrix) && matrix.length === 6) ctm = multiply(ctm, matrix as number[]);
    } else if (fn === ops.paintFormXObjectEnd) ctm = stack.pop() ?? ctm;
    else if (fn === ops.constructPath && Array.isArray(args)) {
      // [paint op, path data, minMax]; a path that is only a clip (endPath) draws nothing.
      const [paint, , minMax] = args;
      if (paint === ops.endPath || !isRect(minMax)) continue;
      const [x0, y0, x1, y1] = minMax;
      if (!(x1 >= x0 && y1 >= y0)) continue;
      boxes.push(transformBox(ctm, x0, y0, x1, y1));
    } else if (fn === ops.paintImageXObject || fn === ops.paintInlineImageXObject || fn === ops.paintImageMaskXObject) {
      boxes.push(transformBox(ctm, 0, 0, 1, 1));
    }
  }
  return boxes;
}

function isRect(value: unknown): value is [number, number, number, number] {
  return (
    value !== null &&
    typeof value === 'object' &&
    (value as ArrayLike<unknown>).length === 4 &&
    Array.from(value as ArrayLike<unknown>).every((n) => typeof n === 'number' && Number.isFinite(n))
  );
}
