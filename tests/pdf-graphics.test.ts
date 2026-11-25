import { describe, expect, it } from 'vitest';
import { graphicBoxes, type DrawingOps } from '../src/pdf/graphics';

const OPS: DrawingOps = {
  save: 10,
  restore: 11,
  transform: 12,
  constructPath: 91,
  endPath: 28,
  paintFormXObjectBegin: 74,
  paintFormXObjectEnd: 75,
  paintImageXObject: 85,
  paintInlineImageXObject: 86,
  paintImageMaskXObject: 83,
  paintImageXObjectRepeat: 88,
  paintImageMaskXObjectRepeat: 89,
  paintImageMaskXObjectGroup: 84,
  paintInlineImageXObjectGroup: 87,
};
const FILL = 22;

describe('graphicBoxes', () => {
  it('maps path bounds through the current transform and restores it', () => {
    const fn = [OPS.save, OPS.transform, OPS.constructPath, OPS.restore, OPS.constructPath];
    const args = [null, [2, 0, 0, 2, 100, 50], [FILL, [], [0, 0, 10, 5]], null, [FILL, [], [0, 0, 10, 5]]];
    expect(graphicBoxes(fn, args, OPS)).toEqual([
      { x0: 100, y0: 50, x1: 120, y1: 60 },
      { x0: 0, y0: 0, x1: 10, y1: 5 },
    ]);
  });

  it('ignores clip-only paths and draws images as the unit square under the transform', () => {
    const fn = [OPS.constructPath, OPS.transform, OPS.paintImageXObject];
    const args = [[OPS.endPath, [], [0, 0, 500, 500]], [200, 0, 0, 100, 50, 60], ['img_p0_1']];
    expect(graphicBoxes(fn, args, OPS)).toEqual([{ x0: 50, y0: 60, x1: 250, y1: 160 }]);
  });

  it('applies a form XObject matrix only inside the form', () => {
    const fn = [OPS.paintFormXObjectBegin, OPS.constructPath, OPS.paintFormXObjectEnd, OPS.constructPath];
    // pdf.js passes the form matrix and the path bounds as Float32Arrays.
    const args = [
      [new Float32Array([1, 0, 0, 1, 30, 40]), [0, 0, 10, 10]],
      [FILL, [], new Float32Array([0, 0, 1, 1])],
      null,
      [FILL, [], new Float32Array([0, 0, 1, 1])],
    ];
    expect(graphicBoxes(fn, args, OPS)).toEqual([
      { x0: 30, y0: 40, x1: 31, y1: 41 },
      { x0: 0, y0: 0, x1: 1, y1: 1 },
    ]);
  });

  it('reads the images of repeated and grouped image ops', () => {
    const fn = [OPS.paintImageXObjectRepeat, OPS.paintImageMaskXObjectGroup];
    const args = [
      ['img', 10, 20, [0, 0, 100, 50]],
      [[{ transform: [5, 0, 0, 5, 300, 300] }]],
    ];
    expect(graphicBoxes(fn, args, OPS)).toEqual([
      { x0: 0, y0: 0, x1: 10, y1: 20 },
      { x0: 100, y0: 50, x1: 110, y1: 70 },
      { x0: 300, y0: 300, x1: 305, y1: 305 },
    ]);
  });
});
