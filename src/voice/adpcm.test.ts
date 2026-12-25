import { describe, expect, it } from 'vitest';
import { AdpcmEncoder, decodeAdpcm } from './adpcm';

const RATE = 16000;
const BLOCK = 2560;

/** A repeatable source of random numbers from 0 to 1, so the tests never flake. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A sum of sine tones, each given as [hertz, amplitude]. */
function tones(count: number, parts: [number, number][]): Float32Array<ArrayBuffer> {
  const pcm = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    for (const [hz, amplitude] of parts) pcm[i] += amplitude * Math.sin((2 * Math.PI * hz * i) / RATE);
  }
  return pcm;
}

/** Encodes a signal block by block with one encoder, as the microphone path does. */
function encodeBlocks(signal: Float32Array, size = BLOCK, encoder = new AdpcmEncoder()): Uint8Array<ArrayBuffer>[] {
  const blocks: Uint8Array<ArrayBuffer>[] = [];
  for (let at = 0; at < signal.length; at += size) blocks.push(encoder.encode(signal.subarray(at, at + size)));
  return blocks;
}

/** Decodes every block on its own and joins the results. */
function decodeBlocks(blocks: Uint8Array[]): Float32Array<ArrayBuffer> {
  const parts = blocks.map(decodeAdpcm);
  const pcm = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    pcm.set(part, at);
    at += part.length;
  }
  return pcm;
}

/** Decodes all the blocks as one unbroken run from the first block's header, ignoring the later headers. */
function decodeContinuous(blocks: Uint8Array[]): Float32Array<ArrayBuffer> {
  const joined = new Uint8Array(4 + blocks.reduce((sum, block) => sum + block.length - 4, 0));
  joined.set(blocks[0].subarray(0, 4));
  let at = 4;
  for (const block of blocks) {
    joined.set(block.subarray(4), at);
    at += block.length - 4;
  }
  return decodeAdpcm(joined);
}

/** Signal-to-noise ratio in decibels of what was heard against the clean signal. */
function snrDb(clean: Float32Array, heard: Float32Array): number {
  let signal = 0;
  let noise = 0;
  for (let i = 0; i < clean.length; i++) {
    signal += clean[i] * clean[i];
    noise += (clean[i] - heard[i]) ** 2;
  }
  return 10 * Math.log10(signal / noise);
}

/** A quick exact comparison (expect().toEqual is slow on long arrays). */
function sameSamples(a: Float32Array, b: Float32Array): boolean {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

function expectWithinRange(pcm: Float32Array): void {
  for (const value of pcm) {
    if (!(value >= -1 && value <= 1)) throw new Error(`decoded value out of range: ${value}`);
  }
}

describe('block layout', () => {
  it('packs 2560 samples into 1284 bytes', () => {
    expect(new AdpcmEncoder().encode(new Float32Array(BLOCK)).length).toBe(1284);
  });

  it('uses 4 + ceil(n / 2) bytes and flags an odd count', () => {
    for (const count of [0, 1, 2, 3, 7, 160, 161]) {
      const block = new AdpcmEncoder().encode(tones(count, [[440, 0.5]]));
      expect(block.length).toBe(4 + Math.ceil(count / 2));
      expect(block[3]).toBe(count % 2);
    }
  });

  it('puts the earlier sample in the low half of each byte', () => {
    // From rest, full scale up is code 7 and full scale down right after is code 15.
    expect([...new AdpcmEncoder().encode(Float32Array.of(1, -1))]).toEqual([0, 0, 0, 0, 0xf7]);
    expect([...new AdpcmEncoder().encode(Float32Array.of(1))]).toEqual([0, 0, 0, 1, 0x07]);
    expect([...decodeAdpcm(Uint8Array.of(0, 0, 0, 1, 0x07))]).toEqual([11 / 32768]);
    expect([...decodeAdpcm(Uint8Array.of(0, 0, 0, 0, 0xf7))]).toEqual([11 / 32768, -19 / 32768]);
  });

  it('reads the starting value as a little-endian signed 16-bit number', () => {
    // Code 0 at the finest step changes nothing, so the output is the header value itself.
    expect([...decodeAdpcm(Uint8Array.of(0x34, 0x12, 0, 0, 0x00))]).toEqual([0x1234 / 32768, 0x1234 / 32768]);
    expect([...decodeAdpcm(Uint8Array.of(0x00, 0x80, 0, 0, 0x00))]).toEqual([-1, -1]);
    expect([...decodeAdpcm(Uint8Array.of(0xff, 0xff, 0, 1, 0x00))]).toEqual([-1 / 32768]);
  });

  it('writes the state before the first sample into each header', () => {
    const blocks = encodeBlocks(tones(BLOCK * 4, [[440, 0.5]]));
    expect([...blocks[0].subarray(0, 4)]).toEqual([0, 0, 0, 0]);
    for (let k = 1; k < blocks.length; k++) {
      const previous = decodeAdpcm(blocks[k - 1]);
      const header = new DataView(blocks[k].buffer).getInt16(0, true);
      expect(header).toBe(previous[previous.length - 1] * 32768);
      expect(blocks[k][2]).toBeGreaterThan(0);
      expect(blocks[k][2]).toBeLessThanOrEqual(88);
    }
  });

  it('starts over after reset', () => {
    const signal = tones(BLOCK, [[440, 0.5]]);
    const encoder = new AdpcmEncoder();
    const first = encoder.encode(signal);
    expect(encoder.encode(signal)).not.toEqual(first);
    encoder.reset();
    expect(encoder.encode(signal)).toEqual(first);
  });
});

describe('sound quality', () => {
  it('round-trips odd lengths to the same length', () => {
    for (const count of [1, 3, 159, 2559]) {
      const signal = tones(count, [[440, 0.5]]);
      const heard = decodeAdpcm(new AdpcmEncoder().encode(signal));
      expect(heard.length).toBe(count);
      if (count > 100) expect(snrDb(signal, heard)).toBeGreaterThan(10);
    }
  });

  it('keeps a 440 Hz sine clean', () => {
    const signal = tones(RATE, [[440, 0.5]]);
    // Measured: 32.2 dB.
    expect(snrDb(signal, decodeBlocks(encodeBlocks(signal)))).toBeGreaterThan(30);
  });

  it('keeps a mix of 300, 1200 and 2500 Hz clean', () => {
    const signal = tones(RATE, [
      [300, 0.3],
      [1200, 0.2],
      [2500, 0.1],
    ]);
    // Measured: 26.9 dB.
    expect(snrDb(signal, decodeBlocks(encodeBlocks(signal)))).toBeGreaterThan(24);
  });

  it('keeps silence silent', () => {
    const heard = decodeBlocks(encodeBlocks(new Float32Array(BLOCK * 3)));
    expect(heard.length).toBe(BLOCK * 3);
    expect(heard.every((value) => value === 0)).toBe(true);
  });

  it('settles back to exact silence after sound', () => {
    const signal = new Float32Array(BLOCK * 3);
    signal.set(tones(BLOCK, [[440, 0.9]]));
    const blocks = encodeBlocks(signal);
    expect(decodeAdpcm(blocks[2]).every((value) => value === 0)).toBe(true);
  });
});

describe('block independence', () => {
  it('decodes each block alone exactly as in an unbroken decode, even after many blocks', () => {
    const random = seeded(1);
    const signal = tones(BLOCK * 200, [
      [300, 0.3],
      [1200, 0.2],
      [2500, 0.1],
    ]);
    for (let i = 0; i < signal.length; i++) signal[i] += (random() - 0.5) * 0.1;
    const blocks = encodeBlocks(signal);
    const unbroken = decodeContinuous(blocks);
    expect(unbroken.length).toBe(signal.length);
    for (let k = 0; k < blocks.length; k++) {
      expect(sameSamples(decodeAdpcm(blocks[k]), unbroken.subarray(k * BLOCK, (k + 1) * BLOCK))).toBe(true);
    }
    // The sound is still the right one that late, not just the same on both sides.
    expect(snrDb(signal.subarray(199 * BLOCK), decodeAdpcm(blocks[199]))).toBeGreaterThan(20);
  });

  it('holds for small blocks too', () => {
    const signal = tones(320 * 50, [[440, 0.5]]);
    const blocks = encodeBlocks(signal, 320);
    const unbroken = decodeContinuous(blocks);
    for (let k = 0; k < blocks.length; k++) {
      expect(sameSamples(decodeAdpcm(blocks[k]), unbroken.subarray(k * 320, (k + 1) * 320))).toBe(true);
    }
  });
});

describe('bad input', () => {
  it('clamps full-scale and out-of-range sound without throwing', () => {
    const random = seeded(2);
    const wild = new Float32Array(BLOCK);
    for (let i = 0; i < wild.length; i++) wild[i] = random() < 0.05 ? NaN : (random() - 0.5) * 6;
    const square = new Float32Array(BLOCK).map((_, i) => (i % 40 < 20 ? 1 : -1));
    const odd = Float32Array.of(2, -2, NaN, Infinity, -Infinity, 1, -1, 1e30, -1e30, 0);
    for (const signal of [wild, square, odd]) {
      const heard = decodeAdpcm(new AdpcmEncoder().encode(signal));
      expect(heard.length).toBe(signal.length);
      expectWithinRange(heard);
    }
  });

  it('treats NaN as silence and anything beyond full scale as full scale', () => {
    const afterLoud = (rest: number) => new AdpcmEncoder().encode(new Float32Array(100).fill(rest).fill(1, 0, 10));
    expect(afterLoud(NaN)).toEqual(afterLoud(0));
    const steady = (value: number) => new AdpcmEncoder().encode(new Float32Array(100).fill(value));
    expect(steady(Infinity)).toEqual(steady(1));
    expect(steady(-7)).toEqual(steady(-1));
  });

  it('reaches both ends of the range on a full-scale square wave', () => {
    const square = new Float32Array(RATE).map((_, i) => (i % 80 < 40 ? 1 : -1));
    const heard = decodeBlocks(encodeBlocks(square));
    expectWithinRange(heard);
    expect(heard.reduce((a, b) => Math.max(a, b))).toBeGreaterThan(0.99);
    expect(heard.reduce((a, b) => Math.min(a, b))).toBeLessThan(-0.99);
  });

  it('never throws on random bytes', () => {
    const random = seeded(3);
    for (let round = 0; round < 3000; round++) {
      const block = new Uint8Array(Math.floor(random() * 300));
      for (let i = 0; i < block.length; i++) block[i] = Math.floor(random() * 256);
      const heard = decodeAdpcm(block);
      expect(heard.length).toBe(Math.max(0, (block.length - 4) * 2 - (block.length >= 4 ? block[3] & 1 : 0)));
      expectWithinRange(heard);
    }
  });

  it('gives nothing for a block shorter than its header', () => {
    for (const block of [Uint8Array.of(), Uint8Array.of(1), Uint8Array.of(1, 2, 3)]) expect(decodeAdpcm(block).length).toBe(0);
    expect(decodeAdpcm(Uint8Array.of(1, 2, 3, 0)).length).toBe(0);
    expect(decodeAdpcm(Uint8Array.of(1, 2, 3, 1)).length).toBe(0);
  });

  it('clamps a step index above 88', () => {
    const block = new AdpcmEncoder().encode(tones(200, [[440, 0.5]]));
    const top = block.slice();
    top[2] = 88;
    for (const index of [89, 200, 255]) {
      const junk = block.slice();
      junk[2] = index;
      expect(sameSamples(decodeAdpcm(junk), decodeAdpcm(top))).toBe(true);
    }
  });

  it('decodes a view with a byte offset the same as a copy', () => {
    const blocks = encodeBlocks(tones(BLOCK * 2, [[440, 0.5]]));
    const block = blocks[1];
    const packet = new Uint8Array(7 + block.length + 5).fill(0xa5);
    packet.set(block, 7);
    const view = packet.subarray(7, 7 + block.length);
    expect(view.byteOffset).toBe(7);
    expect(sameSamples(decodeAdpcm(view), decodeAdpcm(block))).toBe(true);
    expect(snrDb(tones(BLOCK * 2, [[440, 0.5]]).subarray(BLOCK), decodeAdpcm(view))).toBeGreaterThan(20);
  });
});
