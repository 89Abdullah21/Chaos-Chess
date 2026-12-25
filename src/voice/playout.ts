import { Resampler } from './resample';

/** Buffering added before a new stretch of speech, in ms: where it starts, its limits, and how far it moves at a time. */
const START_MS = 120;
const MIN_MS = 80;
const MAX_MS = 600;
const RAISE_MS = 60;
const LOWER_MS = 20;
/** Seconds without trouble before the buffering is trimmed again. */
const CALM = 10;
/** A packet can only be joined onto sound that still ends at least this many seconds from now. */
const AHEAD = 0.005;
/** A packet that carries straight on within this many seconds of the sound running out was late, not a pause. */
const LATE = 0.25;
/** Seconds of sound that may pile up beyond the buffering before packets are skipped to catch up. */
const BACKLOG = 0.4;

/**
 * Lines up one talker's sound packets for playing. Packets come over the internet unevenly, so each stretch of
 * speech is held back a little and its packets are then placed end to end, to the exact sample, so the joins
 * cannot click. The hold-back grows when packets turn up too late and shrinks again when things are calm.
 */
export class Playout {
  private readonly outRate: number;
  private readonly rate: number;
  private readonly resampler: Resampler;
  private delayMs = START_MS;
  /** The stretch being scheduled, in output samples: where it starts on the audio clock (-1 before any packet) and how much is placed. */
  private start = -1;
  private count = 0;
  /** The position on the talker's clock that the next packet should have. */
  private next = 0;
  /** When the buffering last changed, on the audio clock. */
  private changed = 0;

  constructor(outRate: number, rate = 16000) {
    this.outRate = outRate;
    this.rate = rate;
    this.resampler = new Resampler(rate, outRate);
  }

  /** Seconds of buffering currently being added before a new stretch of speech starts playing. */
  get delay(): number {
    return this.delayMs / 1000;
  }

  /**
   * ts: the position of the packet's first sample on the talker's own sample clock (unsigned 32-bit, wraps).
   * pcm: the packet's samples at the packet rate. now: the audio clock in seconds (AudioContext.currentTime).
   * Returns the samples converted to the output rate and the audio-clock time to start them, or null to drop the packet.
   */
  push(ts: number, pcm: Float32Array, now: number): { when: number; samples: Float32Array<ArrayBuffer> } | null {
    const { outRate, rate } = this;
    const first = this.start < 0;
    const end = (this.start + this.count) / outRate;
    // How far past the expected position this packet is, in talker samples; `| 0` keeps it right across the 32-bit wrap.
    const jump = first ? 0 : (ts - this.next) | 0;
    // A repeat or a straggler, however old: playing it would put stale sound out of order.
    if (jump < 0) return null;

    if (first || end - now < AHEAD || jump > rate) {
      if (first) {
        this.changed = now;
      } else if (jump === 0 && now - end < LATE) {
        this.delayMs = Math.min(MAX_MS, this.delayMs + RAISE_MS);
        this.changed = now;
      } else if (now - this.changed >= CALM) {
        this.delayMs = Math.max(MIN_MS, this.delayMs - LOWER_MS);
        this.changed = now;
      }
      // Never before the end of what is already scheduled, so two stretches cannot play over each other.
      this.start = Math.max(Math.ceil((now + this.delay) * outRate), this.start + this.count);
      this.count = 0;
      this.resampler.reset();
    } else if (end - now > this.delay + BACKLOG) {
      // A burst after a stall: skip this packet, and any silence before it, so the talk catches up instead of staying behind.
      this.next = (ts + pcm.length) >>> 0;
      this.resampler.reset();
      return null;
    } else if (jump > 0) {
      this.count += Math.round(jump * outRate / rate);
      this.resampler.reset();
    }

    const samples = this.resampler.push(pcm);
    const when = (this.start + this.count) / outRate;
    this.count += samples.length;
    this.next = (ts + pcm.length) >>> 0;
    return { when, samples };
  }
}
