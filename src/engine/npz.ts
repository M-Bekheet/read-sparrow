/**
 * Minimal reader for NumPy `.npz` voice packs: a ZIP archive of uncompressed (`stored`) `.npy`
 * arrays. Kitten TTS ships its voices this way (`voices_<lang>.npz`, one little-endian float32
 * [510, 256] array per voice). Only what those files use is supported: stored entries, no ZIP64,
 * `<f4` C-order arrays. Anything else is rejected rather than misread.
 */

export class NpzError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NpzError';
  }
}

export interface NpyArray {
  shape: number[];
  data: Float32Array;
}

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const STORED = 0;

function findEndOfCentralDirectory(view: DataView): number {
  // The record is 22 bytes plus an optional comment of up to 65535 bytes.
  const stop = Math.max(0, view.byteLength - 22 - 0xffff);
  for (let offset = view.byteLength - 22; offset >= stop; offset -= 1) {
    if (view.getUint32(offset, true) === EOCD_SIGNATURE) return offset;
  }
  throw new NpzError('Not a ZIP archive (no end of central directory)');
}

/** Lists the archive's entries as name → bytes (views into `buffer`, no copy). */
export function readZipStored(buffer: ArrayBuffer): Map<string, Uint8Array> {
  const view = new DataView(buffer);
  const eocd = findEndOfCentralDirectory(view);
  const count = view.getUint16(eocd + 10, true);
  let offset = view.getUint32(eocd + 16, true);
  const decoder = new TextDecoder();
  const entries = new Map<string, Uint8Array>();
  for (let index = 0; index < count; index += 1) {
    if (offset + 46 > view.byteLength || view.getUint32(offset, true) !== CENTRAL_SIGNATURE) {
      throw new NpzError('Corrupt ZIP central directory');
    }
    const method = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const size = view.getUint32(offset + 24, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const localOffset = view.getUint32(offset + 42, true);
    const name = decoder.decode(new Uint8Array(buffer, offset + 46, nameLength));
    if (method !== STORED || compressedSize !== size) {
      throw new NpzError(`ZIP entry ${name} is compressed; only stored entries are supported`);
    }
    if (localOffset + 30 > view.byteLength || view.getUint32(localOffset, true) !== LOCAL_SIGNATURE) {
      throw new NpzError(`Corrupt ZIP local header for ${name}`);
    }
    const dataStart =
      localOffset + 30 + view.getUint16(localOffset + 26, true) + view.getUint16(localOffset + 28, true);
    if (dataStart + size > view.byteLength) throw new NpzError(`ZIP entry ${name} is truncated`);
    entries.set(name, new Uint8Array(buffer, dataStart, size));
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/** Parses one `.npy` file holding a little-endian float32, C-order array. */
export function readNpyFloat32(bytes: Uint8Array): NpyArray {
  const magic = [0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59]; // \x93NUMPY
  if (bytes.length < 10 || magic.some((value, index) => bytes[index] !== value)) {
    throw new NpzError('Not a .npy array');
  }
  const major = bytes[6] ?? 0;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerLength = major === 1 ? view.getUint16(8, true) : view.getUint32(8, true);
  const headerStart = major === 1 ? 10 : 12;
  const header = new TextDecoder('latin1').decode(bytes.subarray(headerStart, headerStart + headerLength));
  const descr = /'descr'\s*:\s*'([^']+)'/.exec(header)?.[1];
  const fortran = /'fortran_order'\s*:\s*(True|False)/.exec(header)?.[1];
  const shapeText = /'shape'\s*:\s*\(([^)]*)\)/.exec(header)?.[1];
  if (descr !== '<f4' || fortran !== 'False' || shapeText === undefined) {
    throw new NpzError(`Unsupported .npy array (${descr ?? '?'}, fortran_order=${fortran ?? '?'})`);
  }
  const shape = shapeText
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '')
    .map(Number);
  if (shape.some((dimension) => !Number.isInteger(dimension) || dimension < 0)) {
    throw new NpzError('Malformed .npy shape');
  }
  const count = shape.reduce((product, dimension) => product * dimension, 1);
  const dataStart = headerStart + headerLength;
  if (dataStart + count * 4 > bytes.length) throw new NpzError('Truncated .npy data');
  // Copy: the data offset inside the archive is not 4-byte aligned in general.
  const data = new Float32Array(count);
  new Uint8Array(data.buffer).set(bytes.subarray(dataStart, dataStart + count * 4));
  return { shape, data };
}

/** Reads every `<name>.npy` entry of an `.npz` archive. */
export function readNpz(buffer: ArrayBuffer): Map<string, NpyArray> {
  const arrays = new Map<string, NpyArray>();
  for (const [name, bytes] of readZipStored(buffer)) {
    if (!name.endsWith('.npy')) continue;
    arrays.set(name.slice(0, -4), readNpyFloat32(bytes));
  }
  return arrays;
}
