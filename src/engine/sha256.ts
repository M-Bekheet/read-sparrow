/**
 * Small streaming SHA-256.
 *
 * `crypto.subtle.digest` only hashes a whole buffer, and the fp32 model is 326 MB: copying it into
 * one ArrayBuffer just to verify its integrity would roughly double peak memory. This
 * implementation hashes chunk by chunk (chunks come from IndexedDB or the network) with a fixed
 * 64-byte block buffer, so verification costs no extra memory.
 */

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotateRight(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

export class Sha256 {
  private readonly state = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  private readonly block = new Uint8Array(64);
  private readonly words = new Uint32Array(64);
  private blockLength = 0;
  private totalLength = 0;
  private finished = false;
  private digest: string | null = null;

  update(data: ArrayBufferView | ArrayBuffer): this {
    if (this.finished) throw new Error('Sha256: update after digest');
    const bytes =
      data instanceof ArrayBuffer
        ? new Uint8Array(data)
        : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    this.totalLength += bytes.length;
    let offset = 0;
    if (this.blockLength > 0) {
      const take = Math.min(64 - this.blockLength, bytes.length);
      this.block.set(bytes.subarray(0, take), this.blockLength);
      this.blockLength += take;
      offset = take;
      if (this.blockLength === 64) {
        this.compress(this.block, 0);
        this.blockLength = 0;
      }
    }
    while (offset + 64 <= bytes.length) {
      this.compress(bytes, offset);
      offset += 64;
    }
    if (offset < bytes.length) {
      this.block.set(bytes.subarray(offset), 0);
      this.blockLength = bytes.length - offset;
    }
    return this;
  }

  digestHex(): string {
    if (this.digest !== null) return this.digest;
    {
      const bitLength = this.totalLength * 8;
      const padding = new Uint8Array(this.blockLength < 56 ? 56 - this.blockLength : 120 - this.blockLength);
      padding[0] = 0x80;
      this.update(padding);
      const lengthBytes = new Uint8Array(8);
      // 64-bit big-endian length; the high word is computed without 32-bit overflow surprises.
      const high = Math.floor(bitLength / 0x100000000);
      const low = bitLength >>> 0;
      lengthBytes[0] = (high >>> 24) & 0xff;
      lengthBytes[1] = (high >>> 16) & 0xff;
      lengthBytes[2] = (high >>> 8) & 0xff;
      lengthBytes[3] = high & 0xff;
      lengthBytes[4] = (low >>> 24) & 0xff;
      lengthBytes[5] = (low >>> 16) & 0xff;
      lengthBytes[6] = (low >>> 8) & 0xff;
      lengthBytes[7] = low & 0xff;
      this.update(lengthBytes);
      if (this.blockLength !== 0) throw new Error('Sha256: internal padding error');
      this.finished = true;
    }
    let hex = '';
    for (const word of this.state) hex += word.toString(16).padStart(8, '0');
    this.digest = hex;
    return hex;
  }

  private compress(bytes: Uint8Array, offset: number): void {
    const w = this.words;
    for (let index = 0; index < 16; index += 1) {
      const base = offset + index * 4;
      w[index] =
        ((bytes[base] as number) << 24) |
        ((bytes[base + 1] as number) << 16) |
        ((bytes[base + 2] as number) << 8) |
        (bytes[base + 3] as number);
    }
    for (let index = 16; index < 64; index += 1) {
      const w15 = w[index - 15] as number;
      const w2 = w[index - 2] as number;
      const s0 = rotateRight(w15, 7) ^ rotateRight(w15, 18) ^ (w15 >>> 3);
      const s1 = rotateRight(w2, 17) ^ rotateRight(w2, 19) ^ (w2 >>> 10);
      w[index] = ((w[index - 16] as number) + s0 + (w[index - 7] as number) + s1) >>> 0;
    }
    let a = this.state[0] as number;
    let b = this.state[1] as number;
    let c = this.state[2] as number;
    let d = this.state[3] as number;
    let e = this.state[4] as number;
    let f = this.state[5] as number;
    let g = this.state[6] as number;
    let h = this.state[7] as number;
    for (let index = 0; index < 64; index += 1) {
      const s1 = rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25);
      const choice = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + choice + (K[index] as number) + (w[index] as number)) >>> 0;
      const s0 = rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22);
      const majority = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + majority) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    this.state[0] = ((this.state[0] as number) + a) >>> 0;
    this.state[1] = ((this.state[1] as number) + b) >>> 0;
    this.state[2] = ((this.state[2] as number) + c) >>> 0;
    this.state[3] = ((this.state[3] as number) + d) >>> 0;
    this.state[4] = ((this.state[4] as number) + e) >>> 0;
    this.state[5] = ((this.state[5] as number) + f) >>> 0;
    this.state[6] = ((this.state[6] as number) + g) >>> 0;
    this.state[7] = ((this.state[7] as number) + h) >>> 0;
  }
}

/** Convenience for small buffers (tests, JSON files). */
export function sha256Hex(data: ArrayBufferView | ArrayBuffer): string {
  return new Sha256().update(data).digestHex();
}
