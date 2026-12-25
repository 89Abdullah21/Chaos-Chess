/**
 * A small speech coder (IMA ADPCM): 4 bits a sample instead of 16, cheap enough to run on every microphone packet.
 * Each block starts with the coder's state, so a block that arrives after a lost one still decodes correctly.
 */

/** The size of one coding step, from the finest (quiet sound) to the coarsest (loud sound). */
const STEPS = [
  7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143, 157, 173,
  190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066,
  2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289, 16818,
  18500, 20350, 22385, 24623, 27086, 29794, 32767,
];
/** How far the step size moves after each code: small codes make it finer, large ones coarser. */
const INDEX_MOVES = [-1, -1, -1, -1, 2, 4, 6, 8];
const LAST_INDEX = STEPS.length - 1;
const HEADER_BYTES = 4;

/** The sample value a code leads to. Both ends use this same sum, so they can never drift apart. */
function follow(predicted: number, step: number, code: number): number {
  let change = step >> 3;
  if (code & 4) change += step;
  if (code & 2) change += step >> 1;
  if (code & 1) change += step >> 2;
  const next = code & 8 ? predicted - change : predicted + change;
  return next > 32767 ? 32767 : next < -32768 ? -32768 : next;
}

/** The step index to use after a code. */
function move(index: number, code: number): number {
  const next = index + INDEX_MOVES[code & 7];
  return next < 0 ? 0 : next > LAST_INDEX ? LAST_INDEX : next;
}

export class AdpcmEncoder {
  private predicted = 0;
  private index = 0;

  /** Packs sound (floats from -1 to 1) into one block. */
  encode(pcm: Float32Array): Uint8Array<ArrayBuffer> {
    const count = pcm.length;
    const block = new Uint8Array(HEADER_BYTES + ((count + 1) >> 1));
    block[0] = this.predicted & 255;
    block[1] = (this.predicted >> 8) & 255;
    block[2] = this.index;
    block[3] = count & 1;
    for (let i = 0; i < count; i++) {
      const x = pcm[i];
      // The "| 0" turns a NaN into silence.
      const target = Math.round((x > 1 ? 1 : x < -1 ? -1 : x) * 32767) | 0;
      const step = STEPS[this.index];
      let gap = target - this.predicted;
      let code = 0;
      if (gap < 0) {
        code = 8;
        gap = -gap;
      }
      if (gap >= step) {
        code |= 4;
        gap -= step;
      }
      if (gap >= step >> 1) {
        code |= 2;
        gap -= step >> 1;
      }
      if (gap >= step >> 2) code |= 1;
      this.predicted = follow(this.predicted, step, code);
      this.index = move(this.index, code);
      block[HEADER_BYTES + (i >> 1)] |= i & 1 ? code << 4 : code;
    }
    return block;
  }

  /** Forgets the sound so far, for the start of a new stream. */
  reset(): void {
    this.predicted = 0;
    this.index = 0;
  }
}

/** Unpacks one block. Never throws: junk in, some sound (or none) out. */
export function decodeAdpcm(block: Uint8Array): Float32Array<ArrayBuffer> {
  if (block.length < HEADER_BYTES) return new Float32Array(0);
  let predicted = ((block[0] | (block[1] << 8)) << 16) >> 16;
  let index = Math.min(block[2], LAST_INDEX);
  const pcm = new Float32Array(Math.max(0, (block.length - HEADER_BYTES) * 2 - (block[3] & 1)));
  for (let i = 0; i < pcm.length; i++) {
    const byte = block[HEADER_BYTES + (i >> 1)];
    const code = i & 1 ? byte >> 4 : byte & 15;
    predicted = follow(predicted, STEPS[index], code);
    index = move(index, code);
    pcm[i] = predicted / 32768;
  }
  return pcm;
}
