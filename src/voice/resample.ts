/** How far the filter reaches on each side, in samples of the lower rate. Longer is sharper but slower and adds delay. */
const REACH = 20;
/** Where the filter is half way down, as a share of the lower rate, so that nothing is left by half that rate. */
const CUTOFF = 0.45;
/** Shape of the filter's fade-out (a Kaiser window): this value keeps unwanted sound about 60 dB down. */
const BETA = 5.65;
/** Most filter variants kept in memory. Rate pairs that would need more blend between the two nearest. */
const MAX_PHASES = 512;

function gcd(a: number, b: number): number {
  return b ? gcd(b, a % b) : a;
}

/** The Bessel function the Kaiser window is built from. */
function bessel0(x: number): number {
  let sum = 1;
  for (let k = 1, term = 1; term > sum * 1e-12; k++) {
    term *= (x / (2 * k)) ** 2;
    sum += term;
  }
  return sum;
}

/**
 * Changes the sample rate of a stream of mono sound, a chunk at a time, without the whistles and dullness a
 * naive converter adds. The output runs a fixed, tiny amount behind the input (REACH samples of the lower
 * rate, rounded up to a whole input sample: 1.25 to 1.27 ms when one side is 16000 Hz).
 */
export class Resampler {
  /** The two rates with their common factor taken out: every `down` input samples make `up` output samples. */
  private readonly up: number;
  private readonly down: number;
  /** Input samples that go into each output sample. */
  private readonly taps: number;
  private readonly phases: number;
  /** One row of filter weights for each position an output sample can take between two input samples. */
  private readonly table: Float32Array;
  /** The last taps - 1 input samples, followed by the chunk being converted. */
  private buf: Float32Array;
  /** Where the next output sample falls: whole input samples past the start of the next chunk, plus frac / up. */
  private pos = 0;
  private frac = 0;

  constructor(from: number, to: number) {
    const common = gcd(from, to);
    this.up = to / common;
    this.down = from / common;
    const scale = Math.min(1, to / from);
    const half = Math.ceil(REACH / scale);
    this.taps = 2 * half;
    this.phases = Math.min(this.up, MAX_PHASES);
    this.table = new Float32Array((this.phases + 1) * this.taps);
    this.buf = new Float32Array(this.taps - 1);
    if (from === to) return;
    const width = 2 * CUTOFF * scale;
    for (let p = 0; p <= this.phases; p++) {
      for (let k = 0; k < this.taps; k++) {
        const t = p / this.phases + half - 1 - k;
        const edge = 1 - (t * scale / REACH) ** 2;
        if (edge <= 0) continue;
        const sinc = t === 0 ? 1 : Math.sin(Math.PI * width * t) / (Math.PI * width * t);
        this.table[p * this.taps + k] = width * sinc * bessel0(BETA * Math.sqrt(edge)) / bessel0(BETA);
      }
    }
  }

  /** Takes the next chunk of input and returns the output that is ready. */
  push(input: Float32Array): Float32Array<ArrayBuffer> {
    const { up, down, taps, phases, table } = this;
    const n = input.length;
    if (up === down) {
      const copy = new Float32Array(n);
      copy.set(input);
      return copy;
    }
    if (this.buf.length < taps - 1 + n) {
      const grown = new Float32Array(taps - 1 + n);
      grown.set(this.buf.subarray(0, taps - 1));
      this.buf = grown;
    }
    const buf = this.buf;
    buf.set(input, taps - 1);

    let { pos, frac } = this;
    const out = new Float32Array(Math.max(0, Math.ceil(((n - pos) * up - frac) / down)));
    const step = Math.floor(down / up);
    const rest = down % up;
    for (let i = 0; i < out.length; i++) {
      const phase = frac * phases / up;
      const row = Math.floor(phase) * taps;
      const mix = phase - Math.floor(phase);
      let sum = 0;
      if (mix === 0) {
        for (let k = 0; k < taps; k++) sum += table[row + k] * buf[pos + k];
      } else {
        for (let k = 0; k < taps; k++) {
          const w = table[row + k];
          sum += (w + mix * (table[row + taps + k] - w)) * buf[pos + k];
        }
      }
      out[i] = sum;
      pos += step;
      frac += rest;
      if (frac >= up) {
        frac -= up;
        pos++;
      }
    }
    buf.copyWithin(0, n, n + taps - 1);
    this.pos = pos - n;
    this.frac = frac;
    return out;
  }

  /** Forget the sound so far (used when the stream has a gap). */
  reset(): void {
    this.buf.fill(0, 0, this.taps - 1);
    this.pos = 0;
    this.frac = 0;
  }
}
