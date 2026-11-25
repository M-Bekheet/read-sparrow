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
  paintImageXObjectRepeat: number;
  paintImageMaskXObjectRepeat: number;
  paintImageMaskXObjectGroup: number;
  paintInlineImageXObjectGroup: number;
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

/**
 * Beyond this many boxes only marks of a useful size are kept (a scatter plot can draw tens of
 * thousands of dots); the scan itself always covers the whole page.
 */
const MAX_BOXES = 4000;

function toMatrix(value: unknown): readonly number[] | null {
  if (value === null || typeof value !== 'object') return null;
  const list = Array.from(value as ArrayLike<unknown>);
  return list.length === 6 && list.every((n) => typeof n === 'number' && Number.isFinite(n)) ? (list as number[]) : null;
}

export function graphicBoxes(fnArray: ArrayLike<number>, argsArray: ArrayLike<unknown>, ops: DrawingOps): Box[] {
  const boxes: Box[] = [];
  let ctm: Matrix = [1, 0, 0, 1, 0, 0];
  const stack: Matrix[] = [];
  const add = (box: Box): void => {
    if (![box.x0, box.y0, box.x1, box.y1].every(Number.isFinite)) return;
    if (boxes.length >= MAX_BOXES && Math.min(box.x1 - box.x0, box.y1 - box.y0) < 3) return;
    boxes.push(box);
  };
  const image = (matrix: readonly number[] | null): void => {
    const m = matrix === null ? ctm : multiply(ctm, matrix);
    add(transformBox(m, 0, 0, 1, 1));
  };
  for (let index = 0; index < fnArray.length; index += 1) {
    const fn = fnArray[index];
    const args = argsArray[index] as ArrayLike<unknown> | null | undefined;
    const arg = (i: number): unknown => (args === null || args === undefined ? undefined : args[i]);
    if (fn === ops.save) stack.push(ctm);
    else if (fn === ops.restore) ctm = stack.pop() ?? ctm;
    else if (fn === ops.transform) {
      const matrix = toMatrix(args);
      if (matrix !== null) ctm = multiply(ctm, matrix);
    } else if (fn === ops.paintFormXObjectBegin) {
      // [matrix (a Float32Array, or null), bbox]
      stack.push(ctm);
      const matrix = toMatrix(arg(0));
      if (matrix !== null) ctm = multiply(ctm, matrix);
    } else if (fn === ops.paintFormXObjectEnd) ctm = stack.pop() ?? ctm;
    else if (fn === ops.constructPath) {
      // [paint op, path data, minMax]; a path that is only a clip (endPath) draws nothing.
      const paint = arg(0);
      const minMax = arg(2);
      if (paint === ops.endPath || !isRect(minMax)) continue;
      const [x0 = 0, y0 = 0, x1 = -1, y1 = -1] = Array.from(minMax);
      if (!(x1 >= x0 && y1 >= y0)) continue;
      add(transformBox(ctm, x0, y0, x1, y1));
    } else if (fn === ops.paintImageXObject || fn === ops.paintInlineImageXObject || fn === ops.paintImageMaskXObject) {
      image(null);
    } else if (fn === ops.paintImageXObjectRepeat || fn === ops.paintImageMaskXObjectRepeat) {
      // pdf.js folds repeated `save transform paintImage restore` runs into one op:
      // [img, scaleX, scaleY, positions] or [img, scaleX, skewX, skewY, scaleY, positions].
      const repeat = fn === ops.paintImageXObjectRepeat;
      const scaleX = Number(arg(1));
      const scaleY = Number(repeat ? arg(2) : arg(4));
      const skewX = repeat ? 0 : Number(arg(2));
      const skewY = repeat ? 0 : Number(arg(3));
      const positions = arg(repeat ? 3 : 5) as ArrayLike<number> | undefined;
      for (let i = 0; positions !== undefined && i + 1 < positions.length; i += 2) {
        image([scaleX, skewX, skewY, scaleY, positions[i] as number, positions[i + 1] as number]);
      }
    } else if (fn === ops.paintImageMaskXObjectGroup) {
      for (const item of Array.from((arg(0) as ArrayLike<{ transform?: unknown }> | undefined) ?? [])) image(toMatrix(item?.transform));
    } else if (fn === ops.paintInlineImageXObjectGroup) {
      for (const item of Array.from((arg(1) as ArrayLike<{ transform?: unknown }> | undefined) ?? [])) image(toMatrix(item?.transform));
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
