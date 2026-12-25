import { describe, expect, it } from 'vitest';
import { VoiceGate, type GatedPacket } from './gate';

const RATE = 16000;
const PACKET = 2560;
/** 300 ms, the length of the test bursts. */
const BURST = 4800;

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

/** White noise (bell-curve distributed) at the given RMS level. */
function noise(count: number, rms: number, random: () => number): Float32Array<ArrayBuffer> {
  const pcm = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    pcm[i] = rms * Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
  }
  return pcm;
}

/** A sine tone at the given RMS level. */
function tone(count: number, rms: number, hz = 440, rate = RATE): Float32Array<ArrayBuffer> {
  const pcm = new Float32Array(count);
  for (let i = 0; i < count; i++) pcm[i] = rms * Math.SQRT2 * Math.sin((2 * Math.PI * hz * i) / rate);
  return pcm;
}

/** Adds a sound into a signal starting at a sample position. */
function mixIn(signal: Float32Array, sound: Float32Array, at: number): void {
  for (let i = 0; i < sound.length; i++) signal[at + i] += sound[i];
}

/**
 * Pushes a signal packet by packet, giving what each push returned. Like a real capture loop it reuses one buffer and
 * overwrites it after every push, so any packet the gate failed to copy shows up as wrong samples.
 */
function feed(gate: VoiceGate, signal: Float32Array, size = PACKET): GatedPacket[][] {
  const buffer = new Float32Array(size);
  const results: GatedPacket[][] = [];
  for (let at = 0; at + size <= signal.length; at += size) {
    buffer.set(signal.subarray(at, at + size));
    results.push(gate.push(buffer));
    buffer.fill(7);
  }
  return results;
}

/** The numbers of the pushes that sent something. */
function openPushes(results: GatedPacket[][]): number[] {
  return results.flatMap((sent, i) => (sent.length ? [i] : []));
}

/** Splits everything sent into spurts, each beginning at a packet marked start. */
function spurts(results: GatedPacket[][]): GatedPacket[][] {
  const all: GatedPacket[][] = [];
  for (const packet of results.flat()) {
    if (packet.start) all.push([]);
    all[all.length - 1].push(packet);
  }
  return all;
}

/** Checks that every sent packet carries the samples that were pushed at its ts, and that spurts have no holes. */
function expectFaithful(results: GatedPacket[][], signal: Float32Array, size = PACKET): void {
  for (const spurt of spurts(results)) {
    spurt.forEach((packet, i) => {
      expect(packet.ts % size).toBe(0);
      expect(packet.ts).toBe(spurt[0].ts + i * size);
      expect(packet.start).toBe(i === 0);
      expect(packet.pcm.length).toBe(size);
      const pushed = signal.subarray(packet.ts, packet.ts + size);
      expect(packet.pcm.every((value, j) => value === pushed[j])).toBe(true);
    });
  }
}

/** Silence with one 300 ms burst (RMS 0.05) starting at a sample position. */
function burstSignal(count: number, at: number, kind: 'tone' | 'noise', random: () => number): Float32Array<ArrayBuffer> {
  const signal = new Float32Array(count);
  mixIn(signal, kind === 'tone' ? tone(BURST, 0.05) : noise(BURST, 0.05, random), at);
  return signal;
}

describe('what never opens the gate', () => {
  it('stays shut on digital silence, however long', () => {
    const results = feed(new VoiceGate(), new Float32Array(RATE * 300));
    expect(results.length).toBe(1875);
    expect(openPushes(results)).toEqual([]);
  });

  it('stays shut on quiet steady noise', () => {
    const results = feed(new VoiceGate(), noise(RATE * 120, 0.001, seeded(1)));
    expect(openPushes(results)).toEqual([]);
  });
});

describe('the start of speech', () => {
  it('sends the packet before the one where a burst begins, then that one', () => {
    const random = seeded(2);
    for (const kind of ['tone', 'noise'] as const) {
      for (const offset of [0, 1, 319, 700, 1280, 2240, 2500]) {
        const k = 6;
        const signal = burstSignal(PACKET * 12, k * PACKET + offset, kind, random);
        const results = feed(new VoiceGate(), signal);
        for (let i = 0; i < k; i++) expect(results[i]).toEqual([]);
        expect(results[k].map(({ ts, start }) => ({ ts, start }))).toEqual([
          { ts: (k - 1) * PACKET, start: true },
          { ts: k * PACKET, start: false },
        ]);
        expect(results[k + 1].map(({ ts, start }) => ({ ts, start }))).toEqual([{ ts: (k + 1) * PACKET, start: false }]);
        expectFaithful(results, signal);
      }
    }
  });

  it('sends only the first packet when speech begins in it', () => {
    const random = seeded(3);
    for (const kind of ['tone', 'noise'] as const) {
      for (const offset of [0, 1000, 2400]) {
        const signal = burstSignal(PACKET * 4, offset, kind, random);
        const results = feed(new VoiceGate(), signal);
        expect(results[0].map(({ ts, start }) => ({ ts, start }))).toEqual([{ ts: 0, start: true }]);
        expect(results[1].map(({ ts, start }) => ({ ts, start }))).toEqual([{ ts: PACKET, start: false }]);
        expectFaithful(results, signal);
      }
    }
  });

  it('opens for soft speech over a silent background', () => {
    // Two seconds of syllables (a 200 Hz tone swelling four times a second) at RMS 0.006 overall.
    const speech = tone(RATE * 2, 1, 200);
    let energy = 0;
    for (let i = 0; i < speech.length; i++) {
      speech[i] *= 0.5 - 0.5 * Math.cos((2 * Math.PI * 4 * i) / RATE);
      energy += speech[i] * speech[i];
    }
    const gain = 0.006 / Math.sqrt(energy / speech.length);
    const signal = new Float32Array(PACKET * 30);
    mixIn(signal, speech.map((value) => value * gain), PACKET * 5 + 300);
    const results = feed(new VoiceGate(), signal);
    // Open from the packet before the speech to its last packet, without a break.
    const lastSpeechPacket = Math.floor((PACKET * 5 + 300 + speech.length - 1) / PACKET);
    expect(spurts(results).length).toBe(1);
    expect(openPushes(results)[0]).toBe(5);
    expect(results[5][0].ts).toBe(PACKET * 4);
    expect(openPushes(results).at(-1)).toBeGreaterThanOrEqual(lastSpeechPacket);
    expectFaithful(results, signal);

    for (const kind of ['tone', 'noise'] as const) {
      const steady = new Float32Array(PACKET * 6);
      mixIn(steady, kind === 'tone' ? tone(BURST, 0.006) : noise(BURST, 0.006, seeded(4)), PACKET * 2);
      expect(openPushes(feed(new VoiceGate(), steady))[0]).toBe(2);
    }
  });
});

describe('the end of speech', () => {
  it('stays open for a hangover of 500 to 1000 ms, closes, and starts a new spurt at the next speech', () => {
    const random = seeded(5);
    const hangovers = new Set<number>();
    for (const kind of ['tone', 'noise'] as const) {
      for (let offset = 0; offset < PACKET; offset += 97) {
        const first = 5 * PACKET + offset;
        const second = 40 * PACKET + offset;
        const signal = burstSignal(PACKET * 70, first, kind, random);
        mixIn(signal, noise(BURST, 0.05, random), second);
        const results = feed(new VoiceGate(), signal);
        const sent = spurts(results);
        expect(sent.length).toBe(2);
        expectFaithful(results, signal);
        [first, second].forEach((at, i) => {
          const lastBurstPacket = Math.floor((at + BURST - 1) / PACKET);
          const lastSent = sent[i].at(-1)!.ts / PACKET;
          expect(sent[i][0].ts).toBe((Math.floor(at / PACKET) - 1) * PACKET);
          const hangover = ((lastSent - lastBurstPacket) * PACKET * 1000) / RATE;
          expect(hangover).toBeGreaterThanOrEqual(500);
          expect(hangover).toBeLessThanOrEqual(1000);
          hangovers.add(hangover);
        });
      }
    }
    // With 160 ms packets the hangover is 4 or 5 packets.
    expect([...hangovers].sort()).toEqual([640, 800]);
  });
});

describe('a noisy room', () => {
  for (const quietLead of [0, 5]) {
    it(`gives up on steady noise within 40 s (after ${quietLead} s of silence) and still hears speech over it`, () => {
      const random = seeded(6 + quietLead);
      const lead = quietLead * RATE;
      const signal = new Float32Array(PACKET * 1100);
      mixIn(signal, noise(signal.length - lead, 0.01, random), lead);
      // After two and a half minutes of noise: three 300 ms bursts of louder noise, like words.
      const speechAt = [150, 150.5, 151].map((seconds) => seconds * RATE + 1000);
      for (const at of speechAt) mixIn(signal, noise(BURST, 0.06, random), at);
      const results = feed(new VoiceGate(), signal);
      const sent = spurts(results);
      expectFaithful(results, signal);

      // The noise itself: sent for a few seconds at most (measured: about 6 s), then never again.
      expect(sent.length).toBe(2);
      const noiseEnd = (sent[0].at(-1)!.ts + PACKET) / RATE;
      expect(noiseEnd - quietLead).toBeLessThan(40);
      expect(noiseEnd - quietLead).toBeLessThan(10);

      // The speech: opens in the packet where it begins, with the packet before it, and closes again afterwards.
      const speechPacket = Math.floor(speechAt[0] / PACKET);
      expect(results[speechPacket].map(({ ts, start }) => ({ ts, start }))).toEqual([
        { ts: (speechPacket - 1) * PACKET, start: true },
        { ts: speechPacket * PACKET, start: false },
      ]);
      const speechEnd = (sent[1].at(-1)!.ts + PACKET) / RATE;
      expect(speechEnd).toBeGreaterThan(151.3);
      expect(speechEnd).toBeLessThan(151.3 + 1.2);
    });
  }
});

describe('long loud talking', () => {
  for (const kind of ['tone', 'noise'] as const) {
    it(`sends 30 s of ${kind} with short breaths every 2 s without a gap`, () => {
      const random = seeded(8);
      const signal = kind === 'tone' ? tone(PACKET * 188, 0.1) : noise(PACKET * 188, 0.1, random);
      // A 100 ms dip to RMS 0.002 every 2 s, not lined up with the packets.
      for (let at = RATE * 1.5 + 137; at + 1600 < signal.length; at += RATE * 2) {
        for (let i = 0; i < 1600; i++) signal[at + i] *= 0.02;
      }
      const results = feed(new VoiceGate(), signal);
      expect(results.length).toBe(188);
      results.forEach((sent, i) => {
        expect(sent.map(({ ts, start }) => ({ ts, start }))).toEqual([{ ts: i * PACKET, start: i === 0 }]);
      });
      expectFaithful(results, signal);
    });
  }
});

describe('ts', () => {
  it('counts samples across packets of any length', () => {
    const gate = new VoiceGate();
    const loud = tone(9000, 0.1);
    let pushed = 0;
    for (const size of [2560, 100, 4000, 1, 320, 2019]) {
      const sent = gate.push(loud.subarray(pushed, pushed + size));
      expect(sent.map(({ ts, start }) => ({ ts, start }))).toEqual([{ ts: pushed, start: pushed === 0 }]);
      expect(sent[0].pcm).toEqual(loud.subarray(pushed, pushed + size));
      pushed += size;
    }
  });

  it('wraps at 2^32, for the packet kept from before too', () => {
    const gate = new VoiceGate();
    // Getting there for real takes three days of sound, so start the count just short of it.
    (gate as unknown as { pushed: number }).pushed = 2 ** 32 - PACKET - 1000;
    expect(gate.push(new Float32Array(PACKET))).toEqual([]);
    const sent = gate.push(tone(PACKET, 0.05));
    expect(sent.map(({ ts, start }) => ({ ts, start }))).toEqual([
      { ts: 2 ** 32 - PACKET - 1000, start: true },
      { ts: 2 ** 32 - 1000, start: false },
    ]);
    expect(gate.push(tone(PACKET, 0.05)).map(({ ts }) => ts)).toEqual([PACKET - 1000]);
    expect(gate.push(tone(PACKET, 0.05)).map(({ ts }) => ts)).toEqual([2 * PACKET - 1000]);
  });

  it('starts again from zero after reset, with nothing kept from before', () => {
    const gate = new VoiceGate();
    // Left behind: a packet kept for later, and a noise level learned over a minute.
    const results = feed(gate, noise(PACKET * 375, 0.01, seeded(9)));
    expect(results.at(-1)).toEqual([]);
    gate.reset();
    const sent = gate.push(noise(PACKET, 0.01, seeded(9)));
    expect(sent.map(({ ts, start }) => ({ ts, start }))).toEqual([{ ts: 0, start: true }]);

    // Left behind: an open gate.
    gate.reset();
    expect(gate.push(new Float32Array(PACKET))).toEqual([]);

    // Left behind: the loud beginning of an unfinished step.
    expect(gate.push(tone(100, 0.5))).toEqual([]);
    gate.reset();
    expect(gate.push(new Float32Array(PACKET))).toEqual([]);
  });
});

describe('the caller reusing its buffer', () => {
  it('returns the samples as they were when pushed', () => {
    const gate = new VoiceGate();
    const buffer = new Float32Array(PACKET);
    const quiet = noise(PACKET, 0.0005, seeded(10));
    const loud = tone(PACKET, 0.05);

    buffer.set(quiet);
    expect(gate.push(buffer)).toEqual([]);
    buffer.set(loud);
    const sent = gate.push(buffer);
    buffer.fill(1);

    expect(sent.length).toBe(2);
    expect(sent[0].pcm).toEqual(quiet);
    expect(sent[1].pcm).toEqual(loud);
    for (const packet of sent) expect(packet.pcm.buffer).not.toBe(buffer.buffer);
    expect(sent[0].pcm.buffer).not.toBe(sent[1].pcm.buffer);

    // A later push does not disturb what was returned earlier.
    buffer.set(tone(PACKET, 0.1, 1000));
    const later = gate.push(buffer);
    buffer.fill(-1);
    expect(sent[0].pcm).toEqual(quiet);
    expect(sent[1].pcm).toEqual(loud);
    expect(later[0].pcm).toEqual(tone(PACKET, 0.1, 1000));
  });

  it('copies out of a view into a bigger buffer', () => {
    const gate = new VoiceGate();
    const big = new Float32Array(PACKET * 3);
    big.set(tone(PACKET, 0.05), PACKET);
    const sent = gate.push(big.subarray(PACKET, PACKET * 2));
    big.fill(1);
    expect(sent[0].pcm.length).toBe(PACKET);
    expect(sent[0].pcm).toEqual(tone(PACKET, 0.05));
  });
});

describe('other packet lengths and rates', () => {
  for (const size of [320, 333, 1000, 4000]) {
    it(`works with packets of ${size} samples`, () => {
      const random = seeded(11);
      const packets = Math.ceil((RATE * 8) / size);
      expect(openPushes(feed(new VoiceGate(), new Float32Array(size * packets), size))).toEqual([]);
      expect(openPushes(feed(new VoiceGate(), noise(size * packets, 0.001, random), size))).toEqual([]);

      for (const kind of ['tone', 'noise'] as const) {
        for (const offset of [0, 1, 160, 331, 999, 2000, 3999]) {
          const at = Math.ceil((RATE * 2) / size) * size + offset;
          const signal = burstSignal(size * packets, at, kind, random);
          const results = feed(new VoiceGate(), signal, size);
          const sent = spurts(results);
          expect(sent.length).toBe(1);
          expectFaithful(results, signal, size);
          // The whole burst is sent, from its first sample, and not much from before it.
          expect(sent[0][0].ts).toBeLessThanOrEqual(at);
          expect(sent[0][0].ts).toBeGreaterThan(at - 2 * size);
          const lastBurstPacket = Math.floor((at + BURST - 1) / size);
          const hangover = ((sent[0].at(-1)!.ts / size - lastBurstPacket) * size * 1000) / RATE;
          expect(hangover).toBeGreaterThanOrEqual(500);
          expect(hangover).toBeLessThanOrEqual(1000);
        }
      }
    });
  }

  for (const size of [64, 100, 128, 200]) {
    it(`does not clip the start of a burst with packets of ${size} samples, shorter than a step`, () => {
      const random = seeded(12);
      // The step the burst begins in ends several packets later, so more than one packet has to be kept back.
      for (const offset of [0, 1, 79, 150, 201, 300]) {
        const at = RATE / 2 + offset;
        const signal = burstSignal(RATE * 2, at, 'noise', random);
        const results = feed(new VoiceGate(), signal, size);
        const sent = spurts(results);
        expect(sent.length).toBe(1);
        expectFaithful(results, signal, size);
        expect(sent[0][0].ts).toBeLessThanOrEqual(at);
        expect(sent[0][0].ts).toBeGreaterThan(at - 320 - size);
        const lastBurstPacket = Math.floor((at + BURST - 1) / size);
        const hangover = ((sent[0].at(-1)!.ts / size - lastBurstPacket) * size * 1000) / RATE;
        expect(hangover).toBeGreaterThanOrEqual(500);
        expect(hangover).toBeLessThanOrEqual(1000);
      }
    });
  }

  it('still works after a packet of broken (NaN) samples', () => {
    const gate = new VoiceGate();
    expect(gate.push(new Float32Array(PACKET).fill(NaN))).toEqual([]);
    expect(gate.push(new Float32Array(PACKET))).toEqual([]);
    expect(gate.push(tone(PACKET, 0.05)).map(({ ts, start }) => ({ ts, start }))).toEqual([
      { ts: PACKET, start: true },
      { ts: PACKET * 2, start: false },
    ]);
  });

  it('ignores an empty packet', () => {
    const gate = new VoiceGate();
    expect(gate.push(new Float32Array(PACKET))).toEqual([]);
    expect(gate.push(new Float32Array(0))).toEqual([]);
    const sent = gate.push(tone(PACKET, 0.05));
    expect(sent.map(({ ts, start, pcm }) => ({ ts, start, length: pcm.length }))).toEqual([
      { ts: 0, start: true, length: PACKET },
      { ts: PACKET, start: false, length: PACKET },
    ]);
  });

  it('keeps its timing at another sample rate', () => {
    const rate = 8000;
    const size = 1280;
    const signal = new Float32Array(size * 30);
    mixIn(signal, tone(rate * 0.3, 0.05, 440, rate), size * 5 + 100);
    const results = feed(new VoiceGate(rate), signal, size);
    expect(openPushes(results)[0]).toBe(5);
    expect(results[5].map(({ ts, start }) => ({ ts, start }))).toEqual([
      { ts: size * 4, start: true },
      { ts: size * 5, start: false },
    ]);
    const lastBurstPacket = Math.floor((size * 5 + 100 + rate * 0.3 - 1) / size);
    const hangover = ((openPushes(results).at(-1)! - lastBurstPacket) * size * 1000) / rate;
    expect(hangover).toBeGreaterThanOrEqual(500);
    expect(hangover).toBeLessThanOrEqual(1000);
  });
});
