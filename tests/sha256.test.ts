import { describe, expect, it } from 'vitest';
import { Sha256, sha256Hex } from '../src/engine/sha256';

describe('streaming SHA-256', () => {
  it('matches the standard test vectors', () => {
    expect(sha256Hex(new TextEncoder().encode(''))).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
    expect(sha256Hex(new TextEncoder().encode('abc'))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    expect(sha256Hex(new TextEncoder().encode('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'))).toBe(
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
    );
  });

  it('gives the same digest regardless of chunk boundaries', () => {
    const data = new Uint8Array(4097);
    for (let index = 0; index < data.length; index += 1) data[index] = (index * 31) % 256;
    const expected = sha256Hex(data);
    const hasher = new Sha256();
    hasher.update(data.subarray(0, 1));
    hasher.update(data.subarray(1, 63));
    hasher.update(data.subarray(63, 64));
    hasher.update(data.subarray(64, 3000));
    hasher.update(data.subarray(3000));
    expect(hasher.digestHex()).toBe(expected);
    expect(hasher.digestHex()).toBe(expected);
  });
});
