import type { Cue } from './cues';

/*
 * The recordings behind each cue, worked out sample by sample. A struck object
 * rings at several unrelated pitches that fade at different speeds, so a piece
 * landing is: the click of contact, the short bright ring of the piece, the
 * lower and longer ring of the board, and a faint second touch as it settles.
 */

type Rnd = () => number;
/** [frequency in Hz, loudness, seconds to fade by about two thirds] */
type Mode = readonly [number, number, number];

const BOARD: Mode[] = [
  [148, 0.3, 0.03],
  [236, 0.46, 0.028],
  [371, 0.5, 0.022],
  [548, 0.5, 0.018],
  [817, 0.52, 0.014],
];
const PIECE: Mode[] = [
  [1240, 0.62, 0.011],
  [1985, 0.46, 0.008],
  [2870, 0.3, 0.0055],
  [4310, 0.15, 0.0035],
];
/** A small brass bell, struck softly. */
const BELL: Mode[] = [
  [1, 1, 0.42],
  [2.01, 0.42, 0.28],
  [2.74, 0.3, 0.2],
  [4.12, 0.14, 0.11],
  [5.43, 0.07, 0.07],
];

const vary = (rnd: Rnd, amount: number) => 1 + (rnd() * 2 - 1) * amount;

class Tape {
  readonly data: Float32Array<ArrayBuffer>;
  constructor(
    readonly rate: number,
    seconds: number,
    readonly rnd: Rnd,
  ) {
    this.data = new Float32Array(Math.ceil(rate * seconds));
  }

  ring(at: number, modes: Mode[], gain: number, tune = 1, attack = 0.0006) {
    const start = Math.floor(at * this.rate);
    for (const [hz, loud, fade] of modes) {
      const w = (2 * Math.PI * hz * tune * vary(this.rnd, 0.025)) / this.rate;
      const amp = gain * loud * vary(this.rnd, 0.18);
      const f = fade * vary(this.rnd, 0.12) * this.rate;
      const end = Math.min(this.data.length, start + Math.ceil(f * 7));
      for (let i = start; i < end; i++) {
        const n = i - start;
        this.data[i] += amp * Math.sin(w * n) * Math.exp(-n / f) * Math.min(1, n / (attack * this.rate));
      }
    }
  }

  /** Filtered noise. The cutoff slides from `from` to `to` Hz as it fades. */
  hiss(at: number, gain: number, fade: number, from: number, to = from, attack = 0.0003) {
    const start = Math.floor(at * this.rate);
    const f = fade * this.rate;
    const end = Math.min(this.data.length, start + Math.ceil(f * 6));
    let a = 0;
    let b = 0;
    for (let i = start; i < end; i++) {
      const n = i - start;
      const cut = to + (from - to) * Math.exp(-n / f);
      const k = 1 - Math.exp((-2 * Math.PI * cut) / this.rate);
      a += k * (this.rnd() * 2 - 1 - a);
      b += k * (a - b);
      this.data[i] += (gain * b * Math.exp(-n / f) * Math.min(1, n / (attack * this.rate))) / Math.sqrt(k);
    }
  }

  /** A wooden piece put down on a wooden board. `weight` above 1 is a heavier, lower piece. */
  place(at: number, gain = 1, weight = 1) {
    const tune = 1 / weight;
    this.hiss(at, 0.3 * gain, 0.0016, 5200);
    this.ring(at, PIECE, gain, tune);
    this.ring(at + 0.0008, BOARD, gain, tune);
    this.hiss(at, 0.22 * gain, 0.012, 420);
    // It rocks onto its base a moment later.
    const settle = at + 0.026 + this.rnd() * 0.014;
    this.ring(settle, PIECE, gain * 0.16, tune * 1.06);
    this.ring(settle, BOARD, gain * 0.12, tune * 1.04);
  }

  /** Two pieces touching: brighter, with no board under it. */
  clack(at: number, gain: number) {
    this.hiss(at, 0.26 * gain, 0.0012, 6500);
    this.ring(at, PIECE, gain * 0.9, 1.12);
    this.ring(at, PIECE, gain * 0.5, 0.71);
  }

  bell(at: number, hz: number, gain: number) {
    this.ring(at, BELL.map(([r, l, f]) => [r * hz, l, f] as const), gain, 1, 0.002);
  }

  /** Sets the loudest point to `peak` and fades the last few milliseconds to silence. */
  finish(peak: number) {
    const d = this.data;
    let max = 0;
    for (const v of d) max = Math.max(max, Math.abs(v));
    const tail = Math.floor(this.rate * 0.01);
    for (let i = 0; i < d.length; i++) d[i] *= (peak / (max || 1)) * Math.min(1, (d.length - 1 - i) / tail);
    return d;
  }
}

/** Draws one take of a cue. Every take differs slightly, as real ones do. */
export function render(cue: Cue, rate: number, rnd: Rnd = Math.random): Float32Array<ArrayBuffer> {
  const tape = (seconds: number) => new Tape(rate, seconds, rnd);
  switch (cue) {
    case 'move': {
      const t = tape(0.3);
      t.place(0);
      return t.finish(0.62);
    }
    case 'capture': {
      // The pieces knock together, then the winner lands firmly.
      const t = tape(0.38);
      t.clack(0, 0.6);
      t.place(0.058 + rnd() * 0.012, 1.1, 1.08);
      return t.finish(0.8);
    }
    case 'castle': {
      const t = tape(0.5);
      t.place(0, 1, 1.1);
      t.place(0.17 + rnd() * 0.02, 0.85, 0.97);
      return t.finish(0.62);
    }
    case 'promote': {
      const t = tape(1.5);
      t.place(0, 1, 1.12);
      t.bell(0.1, 784, 0.16);
      return t.finish(0.65);
    }
    case 'check': {
      const t = tape(1.1);
      t.place(0, 1.1, 1.05);
      t.bell(0.035, 587, 0.2);
      return t.finish(0.75);
    }
    case 'boom': {
      const t = tape(1.9);
      t.hiss(0, 1, 0.012, 7000, 2500);
      t.hiss(0.004, 1.5, 0.3, 2400, 110, 0.003);
      t.ring(0, [[52, 1.2, 0.2], [77, 0.7, 0.13]], 1, 1, 0.004);
      // Overdriven, like a loud sound close by.
      for (let i = 0; i < t.data.length; i++) t.data[i] = Math.tanh(t.data[i] * 1.8);
      // Splinters coming down.
      for (let i = 0; i < 9; i++) t.clack(0.2 + rnd() * 0.75, 0.05 + rnd() * 0.09);
      return t.finish(0.9);
    }
    case 'collapse': {
      // Timber cracking, then blocks tumbling away.
      const t = tape(1.8);
      t.hiss(0, 0.6, 0.35, 260, 90, 0.05);
      for (let i = 0; i < 4; i++) t.hiss(0.02 + i * 0.05 + rnd() * 0.03, 0.35, 0.007, 3200);
      for (let i = 0; i < 16; i++) {
        const at = 0.08 + Math.pow(rnd(), 1.4) * 1.1;
        t.place(at, (0.75 + rnd() * 0.4) * (1.25 - at), 1.25 + rnd() * 0.9);
      }
      return t.finish(0.8);
    }
    case 'special': {
      const t = tape(1.4);
      t.bell(0, 392, 0.5);
      t.hiss(0, 0.05, 0.002, 3000);
      return t.finish(0.3);
    }
    case 'out': {
      // A king toppled: it falls, bounces and rolls to rest.
      const t = tape(0.9);
      t.place(0, 1, 1.2);
      [0.13, 0.225, 0.295, 0.345, 0.385].forEach((at, i) => t.place(at + rnd() * 0.01, 0.55 * Math.pow(0.66, i), 1.05));
      return t.finish(0.7);
    }
    case 'start': {
      // The last pieces being set in place.
      const t = tape(0.7);
      t.place(0, 0.6, 0.95);
      t.place(0.16, 0.75, 1);
      t.place(0.34, 1, 1.12);
      return t.finish(0.5);
    }
    case 'end': {
      const t = tape(2.4);
      t.place(0, 1, 1.2);
      t.bell(0.12, 392, 0.24);
      t.bell(0.42, 294, 0.24);
      return t.finish(0.65);
    }
  }
}

/** The echo of a small furnished room. */
export function roomEcho(rate: number, rnd: Rnd = Math.random): Float32Array<ArrayBuffer> {
  const d = new Float32Array(Math.floor(rate * 0.32));
  let low = 0;
  for (let i = 0; i < d.length; i++) {
    const t = i / rate;
    const k = 0.55 * Math.exp(-t / 0.12) + 0.06; // soft furnishings soak up the highs first
    low += k * (rnd() * 2 - 1 - low);
    d[i] = t < 0.004 ? 0 : low * Math.exp(-t / 0.06);
  }
  return d;
}
