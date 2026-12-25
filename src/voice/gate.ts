/**
 * Picks out the stretches of microphone sound worth sending: speech yes, silence and steady background noise no.
 * It judges loudness against a running idea of how loud the background is, so it works in a quiet room and a noisy one.
 */

export interface GatedPacket {
  /** How many samples were pushed before this packet's first sample (wraps as an unsigned 32-bit number). */
  ts: number;
  pcm: Float32Array;
  /** True for the first packet after a silence. */
  start: boolean;
}

/** Loudness is judged over steps this long, short enough to catch the start of a word. */
const STEP_SECONDS = 0.02;
/** The background is never taken to be quieter than this, so microphone hiss does not count as speech. */
const QUIETEST_BACKGROUND = 0.001;
/** A step is speech when it is this many times louder than the background. */
const SPEECH_RATIO = 3;
/**
 * How much the background level may rise in one step. It doubles in about 3 seconds: a noise that stays on is given up on
 * within seconds, while talking, which keeps dipping between words, never lets it climb far.
 */
const BACKGROUND_RISE = 1.005;
/** Steps the gate stays open after the last speech (700 ms), so word endings and short pauses are not cut. */
const HANGOVER_STEPS = 35;

export class VoiceGate {
  private readonly stepLength: number;
  private pushed = 0;
  /** The unfinished step: packets need not end where steps do. */
  private stepEnergy = 0;
  private stepFilled = 0;
  private background = QUIETEST_BACKGROUND;
  private stepsSinceSpeech = HANGOVER_STEPS;
  /**
   * Packets not sent yet that are needed if speech turns out to have begun: the last one, and any before it that the
   * unfinished step reaches back into (only packets shorter than a step pile up here).
   */
  private held: GatedPacket[] = [];

  constructor(rate = 16000) {
    this.stepLength = Math.max(1, Math.round(rate * STEP_SECONDS));
  }

  /**
   * Takes the next packet. Returns the packets to send now, oldest first: usually none or this one; when speech has
   * just begun, the one before it too (a few more when packets are shorter than 20 ms), so the start of a word is not
   * clipped.
   */
  push(pcm: Float32Array): GatedPacket[] {
    if (pcm.length === 0) return [];
    const ts = this.pushed;
    this.pushed = (ts + pcm.length) >>> 0;
    const wasOpen = this.stepsSinceSpeech < HANGOVER_STEPS;
    let open = wasOpen;
    for (let i = 0; i < pcm.length; i++) {
      this.stepEnergy += pcm[i] * pcm[i];
      if (++this.stepFilled < this.stepLength) continue;
      const level = Math.sqrt(this.stepEnergy / this.stepLength);
      this.stepEnergy = 0;
      this.stepFilled = 0;
      if (level > SPEECH_RATIO * this.background) {
        this.stepsSinceSpeech = 0;
        open = true;
      } else if (this.stepsSinceSpeech < HANGOVER_STEPS) {
        this.stepsSinceSpeech++;
      }
      // Drop at once to a quieter step, otherwise creep up. Written so that a broken (NaN) step cannot stick.
      const risen = this.background * BACKGROUND_RISE;
      this.background = level < risen ? Math.max(level, QUIETEST_BACKGROUND) : risen;
    }
    // A copy, because the caller may reuse its buffer.
    const packet: GatedPacket = { ts, pcm: pcm.slice(), start: false };
    if (!open) {
      this.held.push(packet);
      while (this.held.length > 1 && ((this.pushed - this.held[1].ts) >>> 0) >= this.stepFilled) this.held.shift();
      return [];
    }
    if (wasOpen) return [packet];
    const sent = [...this.held, packet];
    this.held = [];
    sent[0].start = true;
    return sent;
  }

  /** Forgets everything, for the start of a new stream. */
  reset(): void {
    this.pushed = 0;
    this.stepEnergy = 0;
    this.stepFilled = 0;
    this.background = QUIETEST_BACKGROUND;
    this.stepsSinceSpeech = HANGOVER_STEPS;
    this.held = [];
  }
}
