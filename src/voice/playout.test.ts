import { describe, expect, it } from 'vitest';
import { Playout } from './playout';
import { Resampler } from './resample';

const RATE = 16000;
/** One packet as the game sends them: 160 ms of sound. */
const PACKET = 2560;
const SPAN = PACKET / RATE;

type Placed = NonNullable<ReturnType<Playout['push']>>;

describe.each([16000, 48000, 44100])('Playout at %i Hz', (outRate) => {
  /** A playout fed with numbered 160 ms packets: packet i starts at talker sample base + i * PACKET. */
  function feeder(base = 0) {
    const playout = new Playout(outRate);
    const pcm = new Float32Array(PACKET).fill(0.25);
    const send = (i: number, now: number) => playout.push((base + i * PACKET) >>> 0, pcm, now);
    return { playout, send };
  }

  /** Where a result starts and ends on the audio clock, in output samples; fails unless it starts on a whole sample. */
  function span(r: Placed | null): { from: number; to: number } {
    expect(r).not.toBeNull();
    const from = r!.when * outRate;
    expect(Math.abs(from - Math.round(from))).toBeLessThan(1e-6);
    return { from: Math.round(from), to: Math.round(from) + r!.samples.length };
  }

  /** Checks that a stretch begun by a packet arriving at `now` starts on the first whole sample after the buffering. */
  function startsAt(from: number, now: number, delay: number): void {
    const exact = (now + delay) * outRate;
    expect(from).toBeGreaterThan(exact - 1e-6);
    expect(from).toBeLessThan(exact + 1 + 1e-6);
  }

  // Converting the rate is the slow part, so the full-size packets are only sent in their thousands where none is needed.
  const cases = [[PACKET, outRate === RATE ? 3000 : 30], [41, 3000]];
  it.each(cases)('places on-time packets of %i samples back to back (%i of them)', (size, total) => {
    const playout = new Playout(outRate);
    const pcm = new Float32Array(size);
    let end = -1;
    let gaps = 0, misaligned = 0, past = 0, dropped = 0, length = 0;
    for (let i = 0; i < total; i++) {
      const now = 5 + i * size / RATE;
      const r = playout.push(i * size, pcm, now);
      if (!r) {
        dropped++;
        continue;
      }
      const from = r.when * outRate;
      if (Math.abs(from - Math.round(from)) > 1e-6) misaligned++;
      if (end >= 0 && Math.abs(from - end) > 1e-6) gaps++;
      if (r.when < now) past++;
      end = Math.round(from) + r.samples.length;
      length += r.samples.length;
    }
    expect({ gaps, misaligned, past, dropped }).toEqual({ gaps: 0, misaligned: 0, past: 0, dropped: 0 });
    expect(Math.abs(length - total * size * outRate / RATE)).toBeLessThanOrEqual(1);
    startsAt(end - length, 5, 0.12);
    expect(playout.delay).toBe(0.12);
  });

  it('joins packets without a seam in the sound', () => {
    const size = 331;
    const whole = new Float32Array(size * 12);
    for (let i = 0; i < whole.length; i++) whole[i] = Math.sin(2 * Math.PI * 440 * i / RATE);
    const expected = new Resampler(RATE, outRate).push(whole);
    const playout = new Playout(outRate);
    const got: number[] = [];
    for (let i = 0; i < 12; i++) got.push(...playout.push(i * size, whole.subarray(i * size, (i + 1) * size), i * size / RATE)!.samples);
    expect(got.length).toBe(expected.length);
    let worst = 0;
    for (let i = 0; i < got.length; i++) worst = Math.max(worst, Math.abs(got[i] - expected[i]));
    expect(worst).toBeLessThan(1e-6);
  });

  it('is not disturbed by arrival jitter smaller than the buffering', () => {
    const run = (jitter: (i: number) => number) => {
      const { playout, send } = feeder();
      const whens: number[] = [];
      for (let i = 0; i < 25; i++) whens.push(send(i, 3 + i * SPAN + jitter(i))!.when);
      expect(playout.delay).toBe(0.12);
      return whens;
    };
    let seed = 11;
    const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
    expect(run((i) => (i ? random() * 0.15 - 0.05 : 0))).toEqual(run(() => 0));
  });

  it('starts afresh with more buffering when a packet comes after the sound ran out', () => {
    const { playout, send } = feeder();
    const a = span(send(0, 1));
    const b = span(send(1, 1.16));
    startsAt(a.from, 1, 0.12);
    expect(b.from).toBe(a.to);
    // The sound ends at 1.44; the next packet turns up 60 ms after that.
    const late = span(send(2, 1.5));
    expect(playout.delay).toBe(0.18);
    startsAt(late.from, 1.5, 0.18);
    expect(span(send(3, 1.66)).from).toBe(late.to);
  });

  it('counts a packet that arrives with the sound all but run out as late too', () => {
    const { playout, send } = feeder();
    send(0, 1);
    // The sound ends at 1.28, only 2 ms from now: too close to join on.
    const late = span(send(1, 1.278));
    expect(playout.delay).toBe(0.18);
    startsAt(late.from, 1.278, 0.18);
  });

  it('never buffers more than 600 ms however often packets are late', () => {
    const { playout, send } = feeder();
    let now = 1;
    send(0, now);
    for (let i = 1; i <= 15; i++) {
      const before = playout.delay;
      now += before + SPAN + 0.05;
      const r = span(send(i, now));
      expect(playout.delay).toBeCloseTo(Math.min(0.6, before + 0.06), 10);
      startsAt(r.from, now, playout.delay);
    }
    expect(playout.delay).toBe(0.6);
  });

  it('does not add buffering for a long stall or for a lost packet', () => {
    const { playout, send } = feeder();
    send(0, 1);
    send(1, 1.16);
    // The sound ended at 1.44. Half a second later is a stall or a pause, not a slightly late packet.
    const stalled = span(send(2, 1.95));
    startsAt(stalled.from, 1.95, 0.12);
    // Packet 3 never comes; packet 4 arrives on time, just after the sound ran out.
    const afterLoss = span(send(4, 1.95 + 2 * SPAN));
    startsAt(afterLoss.from, 1.95 + 2 * SPAN, 0.12);
    expect(playout.delay).toBe(0.12);
  });

  it('trims the buffering back to 80 ms while things stay calm', () => {
    const { playout, send } = feeder();
    let now = 1, i = 0;
    send(i, now);
    for (let k = 0; k < 4; k++) {
      now += playout.delay + SPAN + 0.05;
      send(++i, now);
    }
    expect(playout.delay).toBe(0.36);
    // The talker now speaks in short bursts 11 s apart. Each one starts a fresh stretch.
    const seen: number[] = [];
    for (let k = 0; k < 20; k++) {
      now += 11;
      i += 68;
      send(i, now);
      send(++i, now + SPAN);
      seen.push(playout.delay);
    }
    expect(seen.slice(0, 15)).toEqual([0.34, 0.32, 0.3, 0.28, 0.26, 0.24, 0.22, 0.2, 0.18, 0.16, 0.14, 0.12, 0.1, 0.08, 0.08]);
    expect(playout.delay).toBe(0.08);
  });

  it('trims the buffering no more often than every 10 s, and not on the very first packet', () => {
    const { playout, send } = feeder();
    send(0, 5000);
    expect(playout.delay).toBe(0.12);
    // A burst of talk every 4 s: only every third one comes 10 s or more after the last change.
    const seen: number[] = [];
    for (let k = 1; k <= 7; k++) {
      send(k * 25, 5000 + k * 4);
      seen.push(playout.delay);
    }
    expect(seen).toEqual([0.12, 0.12, 0.1, 0.1, 0.1, 0.08, 0.08]);
    // The sound ends at 5028.24. A late packet puts the buffering up and starts the 10 s wait again.
    send(176, 5028.3);
    expect(playout.delay).toBe(0.14);
    send(300, 5036);
    expect(playout.delay).toBe(0.14);
    send(400, 5039);
    expect(playout.delay).toBe(0.12);
  });

  it('drops repeats and packets that turn up after their place has passed', () => {
    const { playout, send } = feeder();
    send(0, 1);
    send(1, 1.16);
    const c = span(send(2, 1.32));
    expect(send(2, 1.33)).toBeNull();
    expect(send(0, 1.34)).toBeNull();
    const d = span(send(3, 1.4));
    expect(d.from).toBe(c.to);
    // Packet 5 overtakes packet 4, which then has no place left.
    const f = span(send(5, 1.6));
    expect(f.from).toBe(d.to + SPAN * outRate);
    expect(send(4, 1.61)).toBeNull();
    expect(span(send(6, 1.76)).from).toBe(f.to);
    // A repeat is dropped even when the sound has run out since.
    expect(send(6, 9)).toBeNull();
    expect(send(3, 9)).toBeNull();
    expect(playout.delay).toBe(0.12);
  });

  it('leaves a 160 ms hole for a lost packet and carries on in the same stretch', () => {
    const { playout, send } = feeder();
    // The first packet is slow, so the rest are comfortably early and the sound has not run out at the loss.
    const a = span(send(0, 1.1));
    const b = span(send(1, 1.16));
    const d = span(send(3, 1.48));
    expect(d.from - b.to).toBe(Math.round(0.16 * outRate));
    expect(d.from).toBe(a.from + Math.round(3 * SPAN * outRate));
    expect(span(send(4, 1.64)).from).toBe(d.to);
    expect(playout.delay).toBe(0.12);
  });

  it('places speech correctly when the talker pauses and resumes', () => {
    const { playout, send } = feeder();
    const pcm = new Float32Array(PACKET);
    send(0, 1.1);
    const b = span(send(1, 1.16));
    // A 100 ms pause while sound is still lined up: the same stretch, with the pause kept as silence.
    const c = playout.push(2 * PACKET + 1600, pcm, 1.42);
    expect(span(c).from).toBe(b.to + 0.1 * outRate);
    expect(c!.when).toBeGreaterThan(1.42);
    // A 3 s pause: the old stretch is long over, so a fresh one starts after the usual buffering.
    const d = playout.push(3 * PACKET + 1600 + 3 * RATE, pcm, 4.58);
    startsAt(span(d).from, 4.58, 0.12);
    expect(d!.when).toBeGreaterThan(4.58);
    // A talker whose clock stands still during silence resumes with the very next position, much later.
    const e = playout.push(4 * PACKET + 1600 + 3 * RATE, pcm, 9);
    startsAt(span(e).from, 9, 0.12);
    expect(playout.delay).toBe(0.12);
  });

  it('starts a fresh stretch after a jump of more than a second, without playing over what is lined up', () => {
    const { send } = feeder();
    send(0, 1);
    send(1, 1);
    const c = span(send(2, 1));
    // 480 ms is still lined up, more than the buffering, so the fresh stretch has to wait for it to finish.
    const far = span(send(20, 1.01));
    expect(far.from).toBe(c.to);
    expect(span(send(21, 1.33)).from).toBe(far.to);
  });

  it('skips packets to catch up when a burst arrives after a stall', () => {
    const { playout, send } = feeder();
    for (let i = 0; i < 3; i++) send(i, 1 + i * SPAN);
    let end = 0, placed = 0, dropped = 0;
    const feed = (i: number, now: number) => {
      const r = send(i, now);
      if (r) {
        const s = span(r);
        if (placed++) expect(s.from).toBe(end);
        end = s.to;
        expect(r.when).toBeGreaterThanOrEqual(now);
      } else {
        dropped++;
      }
      expect(end / outRate - now).toBeLessThanOrEqual(playout.delay + 0.4 + SPAN + 1e-9);
    };
    // Nothing for 3.5 s, then twenty packets at once.
    for (let i = 3; i < 23; i++) feed(i, 5);
    expect(placed).toBeGreaterThanOrEqual(3);
    expect(dropped).toBeGreaterThanOrEqual(14);
    expect(placed + dropped).toBe(20);
    expect(end / outRate - 5).toBeGreaterThan(playout.delay + 0.4);
    // The talk carries on at its normal pace: every packet is placed again, straight after the last.
    dropped = 0;
    for (let i = 23; i < 60; i++) feed(i, 5 + (i - 22) * SPAN);
    expect(dropped).toBe(0);
    expect(playout.delay).toBe(0.12);
  });

  it('keeps working when the talker clock wraps past 2^32', () => {
    const { playout, send } = feeder(2 ** 32 - 2.5 * PACKET);
    const a = span(send(0, 1.1));
    const b = span(send(1, 1.16));
    expect(b.from).toBe(a.to);
    // Packet 2, which straddles the wrap, is lost.
    const d = span(send(3, 1.48));
    expect(d.from).toBe(b.to + Math.round(SPAN * outRate));
    expect(send(1, 1.49)).toBeNull();
    expect(send(3, 1.5)).toBeNull();
    let end = d.to;
    for (let i = 4; i < 12; i++) {
      const s = span(send(i, 1 + i * SPAN));
      expect(s.from).toBe(end);
      end = s.to;
    }
    expect(playout.delay).toBe(0.12);

    // The same with an unbroken run of packets across the wrap.
    const steady = feeder(2 ** 32 - 3 * PACKET - 7);
    end = span(steady.send(0, 2)).to;
    for (let i = 1; i < 8; i++) {
      const s = span(steady.send(i, 2 + i * SPAN));
      expect(s.from).toBe(end);
      end = s.to;
    }
  });

  it('drops a straggler however old it is, and carries on as if it had never come', () => {
    const { playout, send } = feeder(2 ** 32 - 10 * PACKET);
    let end = 0;
    for (let i = 0; i < 20; i++) end = span(send(i, 1 + i * SPAN)).to;
    // Packets from 2.4 s and 3.2 s back turn up again (another route delivered them late).
    expect(send(5, 1 + 19 * SPAN + 0.01)).toBeNull();
    expect(send(0, 1 + 19 * SPAN + 0.02)).toBeNull();
    const live = span(send(20, 1 + 20 * SPAN));
    expect(live.from).toBe(end);
    // The same once the sound has long run out: old packets stay dropped, and the next new one is not held up by them.
    expect(send(3, 8)).toBeNull();
    expect(send(20, 8)).toBeNull();
    startsAt(span(send(21, 8.5)).from, 8.5, 0.12);
    expect(playout.delay).toBe(0.12);
  });

  it.each([1, 2, 6])('keeps a burst short even when %i packets are missing before each one in it', (lost) => {
    const { playout, send } = feeder();
    send(0, 1);
    const gap = lost * SPAN;
    let i = 0, end = 0, placed = 0;
    for (let k = 0; k < 20; k++) {
      i += lost + 1;
      const r = send(i, 5);
      if (!r) continue;
      const s = span(r);
      // Nothing is added once more than the buffering plus 400 ms is lined up.
      if (placed++) expect(s.from - end).toBe(Math.round(gap * outRate));
      if (placed > 1) expect(end / outRate - 5).toBeLessThanOrEqual(playout.delay + 0.4 + 1e-9);
      end = s.to;
    }
    expect(placed).toBeLessThanOrEqual(4);
    expect(end / outRate - 5).toBeLessThanOrEqual(playout.delay + 0.4 + gap + SPAN + 1e-9);
    // The talk carries on at its normal pace and is soon being played again.
    let dropped = 0;
    for (let k = 1; k <= 12; k++) if (!send(i + k, 5 + k * SPAN)) dropped++;
    expect(dropped).toBeLessThanOrEqual(lost + 1);
    expect(playout.delay).toBe(0.12);
  });

  it('never schedules in the past or on top of earlier sound, whatever the network does', () => {
    const { playout, send } = feeder(2 ** 32 - 100 * PACKET);
    const steps = outRate === RATE ? 4000 : 100;
    let seed = 2024 + outRate;
    const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
    let now = 2, i = 0, end = 0, placed = 0;
    let past = 0, overlaps = 0, misaligned = 0, outOfRange = 0;
    const feed = (index: number) => {
      const r = send(index, now);
      if (playout.delay < 0.08 || playout.delay > 0.6) outOfRange++;
      if (!r) return;
      const from = r.when * outRate;
      if (r.when < now) past++;
      if (Math.abs(from - Math.round(from)) > 1e-6) misaligned++;
      if (Math.round(from) < end) overlaps++;
      end = Math.round(from) + r.samples.length;
      placed++;
    };
    for (let step = 0; step < steps; step++) {
      const dice = random();
      if (dice < 0.7) {
        now += Math.max(0, SPAN + random() * 0.25 - 0.05);
        feed(i++);
      } else if (dice < 0.78) {
        i++;
      } else if (dice < 0.84) {
        feed(i - 1);
      } else if (dice < 0.89) {
        feed(i - 3);
      } else if (dice < 0.94) {
        now += 0.5 + random() * 3;
        for (let n = 5 + Math.floor(random() * 15); n > 0; n--) feed(i++);
      } else {
        const pause = 1 + Math.floor(random() * 80);
        i += pause;
        now += pause * SPAN * (0.5 + random());
        feed(i++);
      }
    }
    expect({ past, overlaps, misaligned, outOfRange }).toEqual({ past: 0, overlaps: 0, misaligned: 0, outOfRange: 0 });
    expect(placed).toBeGreaterThan(steps / 2);
  });
});
