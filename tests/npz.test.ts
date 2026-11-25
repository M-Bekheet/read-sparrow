import { describe, expect, it } from 'vitest';
import { zipSync } from 'fflate';
import { NpzError, readNpyFloat32, readNpz } from '../src/engine/npz';

function npy(shape: number[], values: number[], descr = '<f4'): Uint8Array {
  let header = `{'descr': '${descr}', 'fortran_order': False, 'shape': (${shape.join(', ')}${shape.length === 1 ? ',' : ''}), }`;
  // numpy pads the header with spaces so data starts on a 64-byte boundary, ending in '\n'.
  const total = 10 + header.length + 1;
  header += ' '.repeat((64 - (total % 64)) % 64) + '\n';
  const bytes = new Uint8Array(10 + header.length + values.length * 4);
  bytes.set([0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59, 1, 0]);
  new DataView(bytes.buffer).setUint16(8, header.length, true);
  bytes.set(new TextEncoder().encode(header), 10);
  new Float32Array(bytes.buffer, 10 + header.length, values.length).set(values);
  return bytes;
}

describe('readNpz', () => {
  it('reads stored float32 arrays by name', () => {
    const archive = zipSync(
      { 'grace.npy': npy([2, 3], [1, 2, 3, 4, 5, 6]), 'otis.npy': npy([1, 2], [7, 8]) },
      { level: 0 },
    );
    const arrays = readNpz(archive.buffer.slice(archive.byteOffset, archive.byteOffset + archive.byteLength) as ArrayBuffer);
    expect([...arrays.keys()].sort()).toEqual(['grace', 'otis']);
    expect(arrays.get('grace')?.shape).toEqual([2, 3]);
    expect(Array.from(arrays.get('grace')?.data ?? [])).toEqual([1, 2, 3, 4, 5, 6]);
    expect(Array.from(arrays.get('otis')?.data ?? [])).toEqual([7, 8]);
  });

  it('rejects compressed entries instead of misreading them', () => {
    const archive = zipSync({ 'a.npy': npy([4], [0, 0, 0, 0]) }, { level: 9 });
    expect(() => readNpz(archive.buffer as ArrayBuffer)).toThrow(NpzError);
  });

  it('rejects non-float32 arrays and non-zip data', () => {
    expect(() => readNpyFloat32(npy([1], [0], '<f8'))).toThrow(NpzError);
    expect(() => readNpz(new ArrayBuffer(64))).toThrow(NpzError);
  });
});
