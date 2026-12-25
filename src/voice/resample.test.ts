import { describe, expect, it } from 'vitest';
import { Resampler } from './resample';

const DOWN = [[48000, 16000], [44100, 16000]];
const UP = [[16000, 48000], [16000, 44100]];
const PAIRS = [...DOWN, ...UP];

const db = (ratio: number) => 20 * Math.log10(ratio);

function sine(rate: number, freq: number, seconds: number, level = 1): Float32Array {
  const x = new Float32Array(Math.round(rate * seconds));
  for (let i = 0; i < x.length; i++) x[i] = level * Math.sin(2 * Math.PI * freq * i / rate);
  return x;
}

/** Repeatable noise in -1..1, so failures can be reproduced. */
function noise(n: number, seed = 1): Float32Array {
  const x = new Float32Array(n);
  let s = seed;
  for (let i = 0; i < n; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    x[i] = s / 2 ** 31 - 1;
  }
  return x;
}

/** Pushes a signal through in chunks whose sizes come from `size`, and joins the output. */
function convert(r: Resampler, x: Float32Array, size: (i: number) => number = () => x.length): Float32Array {
  const parts: Float32Array[] = [];
  for (let at = 0, i = 0; at < x.length; i++) {
    const n = Math.max(1, Math.min(size(i), x.length - at));
    parts.push(r.push(x.subarray(at, at + n)));
    at += n;
  }
  const out = new Float32Array(parts.reduce((sum, p) => sum + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** Finds the best-fitting sine at one frequency: its peak level, and the peak level of everything else. */
function fit(x: Float32Array, rate: number, freq: number, skip: number): { tone: number; rest: number } {
  const w = 2 * Math.PI * freq / rate;
  let ss = 0, cc = 0, sc = 0, xs = 0, xc = 0;
  for (let i = skip; i < x.length; i++) {
    const s = Math.sin(w * i), c = Math.cos(w * i);
    ss += s * s;
    cc += c * c;
    sc += s * c;
    xs += x[i] * s;
    xc += x[i] * c;
  }
  const det = ss * cc - sc * sc;
  const a = (xs * cc - xc * sc) / det, b = (xc * ss - xs * sc) / det;
  let left = 0;
  for (let i = skip; i < x.length; i++) left += (x[i] - a * Math.sin(w * i) - b * Math.cos(w * i)) ** 2;
  return { tone: Math.hypot(a, b), rest: Math.sqrt(2 * left / (x.length - skip)) };
}

/** The strongest single frequency at or above `from` Hz, as a peak level (a full-scale sine reads 1). */
function strongestAbove(x: Float32Array, rate: number, from: number, skip: number): number {
  const n = 1024;
  let best = 0;
  for (let f = from; f <= rate / 2; f += rate / n) {
    let re = 0, im = 0;
    for (let i = 0; i < n; i++) {
      const v = x[skip + i] * (1 - Math.cos(2 * Math.PI * i / n));
      re += v * Math.cos(2 * Math.PI * f * i / rate);
      im += v * Math.sin(2 * Math.PI * f * i / rate);
    }
    best = Math.max(best, 2 * Math.hypot(re, im) / n);
  }
  return best;
}

function rms(x: Float32Array, skip = 0): number {
  let sum = 0;
  for (let i = skip; i < x.length; i++) sum += x[i] * x[i];
  return Math.sqrt(sum / (x.length - skip));
}

describe('Resampler', () => {
  it.each(PAIRS)('%i -> %i: a 1000 Hz sine keeps its pitch and level', (from, to) => {
    const out = convert(new Resampler(from, to), sine(from, 1000, 0.3));
    const { tone, rest } = fit(out, to, 1000, Math.ceil(to / 50));
    expect(Math.abs(db(tone))).toBeLessThan(0.5);
    expect(db(rest)).toBeLessThan(-50);
  });

  it.each(DOWN)('%i -> %i: a 12000 Hz sine, too high for the new rate, is cut by 40 dB or more', (from, to) => {
    const input = sine(from, 12000, 0.3);
    const out = convert(new Resampler(from, to), input);
    expect(db(rms(out, Math.ceil(to / 50)) / rms(input))).toBeLessThan(-40);
  });

  it.each(DOWN)('%i -> %i: nothing from half the new rate upward gets through', (from, to) => {
    for (let freq = to / 2; freq < from / 2; freq += 731) {
      const input = sine(from, freq, 0.06);
      expect(db(rms(convert(new Resampler(from, to), input), Math.ceil(to / 50)) / rms(input))).toBeLessThan(-55);
    }
  });

  it.each(UP)('%i -> %i: a 3000 Hz sine gains no copies above 9000 Hz', (from, to) => {
    const out = convert(new Resampler(from, to), sine(from, 3000, 0.3));
    const { tone, rest } = fit(out, to, 3000, Math.ceil(to / 50));
    expect(Math.abs(db(tone))).toBeLessThan(0.5);
    expect(db(strongestAbove(out, to, 9000, Math.ceil(to / 50)) / tone)).toBeLessThan(-40);
    expect(db(rest / tone)).toBeLessThan(-50);
  });

  it.each(PAIRS)('%i -> %i: the level is even across the voice range', (from, to) => {
    for (let freq = 100; freq <= 6400; freq += 700) {
      const out = convert(new Resampler(from, to), sine(from, freq, 0.1));
      expect(Math.abs(db(fit(out, to, freq, Math.ceil(to / 50)).tone))).toBeLessThan(0.05);
    }
  });

  it.each(PAIRS)('%i -> %i: chunks of any size give the same samples as one piece', (from, to) => {
    const x = noise(from / 4);
    sine(from, 440, 0.25, 0.5).forEach((v, i) => (x[i] = x[i] / 2 + v));
    const whole = convert(new Resampler(from, to), x);
    let seed = 7;
    const irregular = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) % 700;
    for (const size of [() => 1, () => 128, () => 960, irregular, (i: number) => (i % 2 ? 1 : 2049)]) {
      const chunked = convert(new Resampler(from, to), x, size);
      expect(chunked.length).toBe(whole.length);
      let worst = 0;
      for (let i = 0; i < whole.length; i++) worst = Math.max(worst, Math.abs(chunked[i] - whole[i]));
      expect(worst).toBeLessThan(1e-6);
    }
  });

  // The awkward 44100 pairs, where rounding could creep in, run for millions of samples; the others for less, to stay quick.
  it.each([
    [48000, 16000, 600_000], [44100, 16000, 2_200_000], [16000, 48000, 200_000], [16000, 44100, 800_000],
  ])('%i -> %i: the output count follows the input count, with no drift (%i samples in)', (from, to, total) => {
    const r = new Resampler(from, to);
    const chunk = new Float32Array(4096);
    let fed = 0, got = 0, worst = 0, seed = 3;
    while (fed < total) {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      const n = fed < 3000 ? 1 + (seed % 7) : 1 + (seed % 4096);
      got += r.push(chunk.subarray(0, n)).length;
      fed += n;
      worst = Math.max(worst, Math.abs(got - fed * to / from));
    }
    expect(worst).toBeLessThanOrEqual(1);
  });

  it('gives back an untouched copy, with no delay, when the rates match', () => {
    const r = new Resampler(16000, 16000);
    const x = noise(1000);
    const out = r.push(x);
    expect(out).not.toBe(x);
    expect(out.buffer).not.toBe(x.buffer);
    expect(Array.from(out)).toEqual(Array.from(x));
    expect(r.push(new Float32Array(0)).length).toBe(0);
    expect(Array.from(r.push(x.subarray(0, 3)))).toEqual(Array.from(x.subarray(0, 3)));
  });

  it.each(PAIRS)('%i -> %i: reset() leaves no trace of what came before', (from, to) => {
    const r = new Resampler(from, to);
    r.push(noise(5000));
    r.push(noise(37, 9));
    r.reset();
    expect(rms(r.push(new Float32Array(2000)))).toBe(0);

    r.push(noise(1234, 5));
    r.reset();
    const x = sine(from, 700, 0.05);
    expect(Array.from(r.push(x))).toEqual(Array.from(new Resampler(from, to).push(x)));
  });

  it.each(PAIRS)('%i -> %i: the caller may reuse its input buffer', (from, to) => {
    const x = noise(4800);
    const whole = convert(new Resampler(from, to), x);
    const r = new Resampler(from, to);
    const scratch = new Float32Array(480);
    const parts: number[] = [];
    for (let at = 0; at < x.length; at += 480) {
      scratch.set(x.subarray(at, at + 480));
      const out = r.push(scratch);
      scratch.fill(99);
      parts.push(...out);
    }
    expect(parts).toEqual(Array.from(whole));
  });

  it.each(PAIRS)('%i -> %i: the delay is fixed at about a millisecond', (from, to) => {
    const click = new Float32Array(from / 20);
    click[0] = 1;
    const out = convert(new Resampler(from, to), click);
    let peak = 0;
    out.forEach((v, i) => {
      if (Math.abs(v) > Math.abs(out[peak])) peak = i;
    });
    expect(Math.abs(peak / to - 0.00125)).toBeLessThan(0.0001);
  });

  it.each([
    [44100, 48000], [48000, 44100], [11025, 16000], [22050, 16000], [8000, 192000], [192000, 8000], [8000, 11025], [16000, 8000],
  ])('%i -> %i: other rate pairs work too', (from, to) => {
    const r = new Resampler(from, to);
    const x = sine(from, 1000, 0.2);
    const out = convert(r, x, () => 777);
    expect(Math.abs(out.length - x.length * to / from)).toBeLessThanOrEqual(1);
    const { tone, rest } = fit(out, to, 1000, Math.ceil(to / 50));
    expect(Math.abs(db(tone))).toBeLessThan(0.5);
    expect(db(rest)).toBeLessThan(-50);
    const whole = convert(new Resampler(from, to), x);
    expect(Array.from(out)).toEqual(Array.from(whole));
  });

  it('converts a second of 48000 Hz sound to 16000 Hz quickly enough to run live', () => {
    const r = new Resampler(48000, 16000);
    const second = sine(48000, 440, 1);
    let best = Infinity;
    for (let i = 0; i < 8; i++) {
      const start = performance.now();
      r.push(second);
      best = Math.min(best, performance.now() - start);
    }
    expect(best).toBeLessThan(100);
  });
});
