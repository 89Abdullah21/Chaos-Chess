import { Datagrams, deriveKeys, relaySupported } from '../net/relay';
import { AdpcmEncoder, decodeAdpcm } from './adpcm';
import { VoiceGate } from './gate';
import { Playout } from './playout';
import { Resampler } from './resample';
import { RelaySession, type RelayMsg } from './relaySession';

/**
 * The back-up route for a call's sound, for players whose browsers cannot
 * reach each other directly. The microphone is cut into short stretches,
 * packed small, locked (relaySession.ts) and sent through the same public
 * relay the game uses; the other side unpacks and plays them. It is a little
 * slower and plainer than a direct call, but it works wherever the game does.
 */
export interface RelayVoice {
  /** `send` carries set-up messages to that player; `onUp` says whether the two can hear each other this way. */
  peer(id: number, send: (m: RelayMsg) => void, onUp: (up: boolean) => void): RelayPeer;
  /** Talk with this microphone from now on, for a player who started without one. */
  mic(stream: MediaStream): void;
  /** Play the others' voices, or keep quiet. */
  speaker(on: boolean): void;
  close(): void;
}

/** One other player, as the relay reaches them. */
export interface RelayPeer {
  receive(m: RelayMsg): void;
  /** Talk and listen to this player through the relay, or stop. */
  use(on: boolean): void;
  close(): void;
}

/** Samples a second on the wire: enough for clear speech. */
const RATE = 16000;
/** Sound travels in stretches of 160 ms: about six packets a second, a pace the public brokers keep up with. */
const PACKET = 2560;
const TICK_MS = 250;
/** No real packet holds more sound than this. */
const MAX_SAMPLES = RATE;
/** A talker whose clock has jumped back this far, several packets running, has started over. */
const RESTART = 5 * RATE;
const RESTART_PACKETS = 3;
/** How far the sample clock skips when the microphone is picked up again, so listeners begin a new stretch. */
const SKIP = 2 * RATE;

/** A call's connection to the relay: this player's own topic to send on, and everyone else's to listen to. */
class Wire {
  onData: (from: number, data: Uint8Array) => void = () => {};
  /** The relay has (re)connected, so packets can get through. */
  onReady: () => void = () => {};
  private net: Datagrams | null = null;
  private topic = '';
  private closed = false;

  constructor(code: string, me: number, seats: number) {
    deriveKeys(code).then(
      ({ topic }) => {
        if (this.closed) return;
        const base = `${topic}/v`;
        this.topic = base + me;
        const others = Array.from({ length: seats }, (_, i) => base + i).filter((t) => t !== this.topic);
        this.net = new Datagrams(others, (t, data) => this.onData(Number(t.slice(base.length)), data), () => this.onReady());
      },
      () => {},
    );
  }

  send(packet: Uint8Array) {
    this.net?.send(this.topic, packet);
  }

  close() {
    this.closed = true;
    this.net?.close();
    this.net = null;
  }
}

/** Connections opened ahead of a call that has not started yet, and how many askers each is kept for. */
const waiting = new Map<string, { wire: Wire; holders: number }>();
const wireKey = (code: string, me: number, seats: number) => `${code}/${me}/${seats}`;

const audioContext = () =>
  typeof window === 'undefined' ? undefined : (window.AudioContext ?? (window as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext);
const supported = () => relaySupported() && !!audioContext();

/**
 * Connect to the relay ahead of any call, so the back-up route is ready the
 * moment one starts: a new connection can take the relay many seconds to start
 * passing sound. Call the result when it is no longer wanted; once a call has
 * taken the connection over, that does nothing.
 */
export function warmRelayVoice(code: string, me: number, seats: number): () => void {
  if (!supported()) return () => {};
  const key = wireKey(code, me, seats);
  let held = waiting.get(key);
  if (!held) waiting.set(key, (held = { wire: new Wire(code, me, seats), holders: 0 }));
  held.holders++;
  const mine = held;
  let done = false;
  return () => {
    if (done) return;
    done = true;
    if (--mine.holders > 0 || waiting.get(key) !== mine) return;
    waiting.delete(key);
    mine.wire.close();
  };
}

/**
 * A call has ended. Its connection goes back to waiting, so that the next call
 * in the same game starts on one that has long settled; if nobody wants it by
 * the next moment (the game is over), it is closed.
 */
function giveBack(key: string, wire: Wire) {
  wire.onData = wire.onReady = () => {};
  if (waiting.has(key)) return wire.close();
  const held = { wire, holders: 0 };
  waiting.set(key, held);
  setTimeout(() => {
    if (held.holders > 0 || waiting.get(key) !== held) return;
    waiting.delete(key);
    wire.close();
  }, 0);
}

interface Listening {
  playout: Playout;
  out: GainNode;
  /** The latest position heard on the talker's clock, and how many packets in a row have been far behind it. */
  last: number | null;
  behind: number;
}

class Engine implements RelayVoice {
  private session: RelaySession;
  private timer: ReturnType<typeof setInterval>;
  private listening = new Map<number, Listening>();
  private talking = false;
  private setCapture: (on: boolean) => void = () => {};
  /** Lets go of the microphone in use. */
  private uncapture: () => void = () => {};
  /** Everyone's voice goes through here on its way out. */
  private master: GainNode;
  private packet = new Float32Array(PACKET);
  private filled = 0;
  /** Where the current run of microphone sound began on this player's sample clock, and how much of it is packed. */
  private base = 0;
  private packed = 0;
  private gate = new VoiceGate(RATE);
  private coder = new AdpcmEncoder();
  private closed = false;
  private lastPulse = -Infinity;

  constructor(private key: string, private wire: Wire, me: number, stream: MediaStream | null, private ctx: AudioContext) {
    this.master = ctx.createGain();
    this.master.connect(ctx.destination);
    this.session = new RelaySession(
      me,
      (packet) => wire.send(packet),
      (from, ts, block) => this.play(from, ts, block),
    );
    wire.onData = (from, data) => this.session.receive(from, data);
    wire.onReady = () => this.session.hello();
    this.timer = setInterval(this.pulse, TICK_MS);
    // Some browsers hold sound back until the next tap, or pause it while the page is hidden.
    this.wake();
    ctx.addEventListener('statechange', this.wake);
    addEventListener('pointerdown', this.wake);
    document.addEventListener('visibilitychange', this.wake);
    if (stream) this.mic(stream);
  }

  mic(stream: MediaStream) {
    this.uncapture();
    if (!this.closed) this.capture(stream).catch(() => {});
  }

  speaker(on: boolean) {
    this.master.gain.value = on ? 1 : 0;
  }

  peer(id: number, send: (m: RelayMsg) => void, onUp: (up: boolean) => void): RelayPeer {
    const shared = this.session.peer(id, send, onUp);
    const use = (on: boolean) => {
      const l = this.listening.get(id);
      if (on === !!l || this.closed) return;
      if (l) {
        l.out.disconnect();
        this.listening.delete(id);
      } else {
        const out = this.ctx.createGain();
        out.connect(this.master);
        this.listening.set(id, { playout: new Playout(this.ctx.sampleRate, RATE), out, last: null, behind: 0 });
      }
      // The microphone is only read while somebody needs it this way.
      const talking = this.listening.size > 0;
      if (talking === this.talking) return;
      this.talking = talking;
      if (talking) {
        // A fresh start: nothing left over from before the break, and a clock that has visibly moved on.
        this.base = (this.base + this.packed + SKIP) >>> 0;
        this.packed = this.filled = 0;
        this.gate.reset();
        this.coder.reset();
      }
      this.setCapture(talking);
    };
    return {
      receive: (m) => shared.receive(m),
      use,
      close: () => {
        use(false);
        shared.close();
      },
    };
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer);
    this.ctx.removeEventListener('statechange', this.wake);
    removeEventListener('pointerdown', this.wake);
    document.removeEventListener('visibilitychange', this.wake);
    this.session.close();
    giveBack(this.key, this.wire);
    this.ctx.close().catch(() => {});
  }

  /**
   * The call's heartbeat. Page timers slow to a crawl in a tab that is not on
   * screen, so the sound thread, which keeps going, drives this as well.
   */
  private pulse = () => {
    // Not the time of day: that can be set back, and the call would stall until it caught up.
    const now = performance.now();
    if (this.closed || now - this.lastPulse < TICK_MS - 50) return;
    this.lastPulse = now;
    this.session.tick();
  };

  private wake = () => {
    if (!this.closed && this.ctx.state !== 'running') this.ctx.resume().catch(() => {});
  };

  private async capture(stream: MediaStream) {
    const { ctx } = this;
    const source = ctx.createMediaStreamSource(stream);
    let current = true;
    this.uncapture = () => {
      current = false;
      this.setCapture(false);
      this.setCapture = () => {};
      source.disconnect();
    };
    // Nothing is heard from this branch: it only keeps the browser pulling the microphone's sound through.
    const sink = ctx.createGain();
    sink.gain.value = 0;
    sink.connect(ctx.destination);
    const down = new Resampler(ctx.sampleRate, RATE);
    const feed = (chunk: Float32Array) => {
      if (this.talking && current && !this.closed) this.pack(down.push(chunk));
    };
    try {
      await ctx.audioWorklet.addModule(new URL('voice-capture.js', document.baseURI).href);
      if (this.closed || !current) return;
      const node = new AudioWorkletNode(ctx, 'voice-capture', { channelCount: 1, channelCountMode: 'explicit', outputChannelCount: [1] });
      node.port.onmessage = (e) => {
        this.pulse();
        if (e.data instanceof Float32Array) feed(e.data);
      };
      source.connect(node).connect(sink);
      this.setCapture = (on) => node.port.postMessage(on);
      this.setCapture(this.talking);
    } catch {
      if (this.closed || !current) return;
      // Older browsers: the same job, done on the page's own thread.
      const node = ctx.createScriptProcessor(2048, 1, 1);
      node.onaudioprocess = (e) => {
        this.pulse();
        feed(e.inputBuffer.getChannelData(0));
      };
      source.connect(node).connect(sink);
    }
  }

  /** Collect the microphone's sound into packets and send the ones with speech in them. */
  private pack(pcm: Float32Array) {
    for (let at = 0; at < pcm.length; ) {
      const n = Math.min(PACKET - this.filled, pcm.length - at);
      this.packet.set(pcm.subarray(at, at + n), this.filled);
      this.filled += n;
      at += n;
      if (this.filled < PACKET) continue;
      this.filled = 0;
      this.packed += PACKET;
      for (const p of this.gate.push(this.packet)) this.session.sendSound((this.base + p.ts) >>> 0, this.coder.encode(p.pcm));
    }
  }

  private play(from: number, ts: number, block: Uint8Array) {
    const l = this.listening.get(from);
    const { ctx } = this;
    if (!l || ctx.state !== 'running') return;
    const pcm = decodeAdpcm(block);
    if (!pcm.length || pcm.length > MAX_SAMPLES) return;
    if (l.last !== null && ((l.last - ts) | 0) > RESTART) {
      // One old packet is a straggler, and is dropped. Several in a row: the talker has started over.
      if (++l.behind < RESTART_PACKETS) return;
      l.playout = new Playout(ctx.sampleRate, RATE);
      l.last = ts;
    }
    l.behind = 0;
    if (l.last === null || ((ts - l.last) | 0) > 0) l.last = ts;
    const placed = l.playout.push(ts, pcm, ctx.currentTime);
    if (!placed?.samples.length) return;
    const buffer = ctx.createBuffer(1, placed.samples.length, ctx.sampleRate);
    buffer.getChannelData(0).set(placed.samples);
    const node = ctx.createBufferSource();
    node.buffer = buffer;
    node.connect(l.out);
    node.start(placed.when);
  }
}

/** Null where this browser cannot do it; the call then relies on the direct route alone. */
export function openRelayVoice(code: string, me: number, seats: number, stream: MediaStream | null): RelayVoice | null {
  const Ctx = audioContext();
  if (!supported() || !Ctx) return null;
  // First the part that can be refused, so that a refusal leaves the waiting connection as it was.
  let ctx: AudioContext;
  try {
    ctx = new Ctx({ latencyHint: 'interactive' });
  } catch {
    return null;
  }
  // The connection that was kept ready is taken over; without one, a new one is opened now.
  const key = wireKey(code, me, seats);
  const wire = waiting.get(key)?.wire ?? new Wire(code, me, seats);
  waiting.delete(key);
  try {
    return new Engine(key, wire, me, stream, ctx);
  } catch {
    wire.close();
    ctx.close().catch(() => {});
    return null;
  }
}
