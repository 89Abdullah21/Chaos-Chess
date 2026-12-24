import { ICE } from '../net/ice';
import { limiter } from './chat';
import { Store } from './store';

/**
 * A voice call between the two players. Sound goes straight from browser to
 * browser, both ways at once; the game connection only carries the set-up
 * messages below.
 *
 * Each player is simply in the call or not. One joins and the other's screen
 * rings; when both are in, the host's browser makes the connection.
 */
export type VoiceMsg =
  | { k: 'join' }
  | { k: 'leave' }
  /** Confirms a `leave`, in case it crossed with a `join`. */
  | { k: 'bye' }
  | { k: 'sdp'; type: 'offer' | 'answer'; sdp: string }
  | { k: 'ice'; c: RTCIceCandidateInit };

export interface VoiceSnap {
  status: 'off' | 'opening' | 'calling' | 'incoming' | 'connecting' | 'live';
  micOn: boolean;
  /** When the call was connected. */
  since: number | null;
  /** Why there is no call, when that needs saying. */
  note: string | null;
}

export interface VoiceDeps {
  mic(): Promise<MediaStream>;
  connect(): RTCPeerConnection;
  /** Plays the other player's voice; null stops it. */
  speaker(stream: MediaStream | null): void;
}

const RING_MS = 40_000;
const CONNECT_MS = 20_000;
const MAX_SDP = 20_000;
const MAX_ICE = 100;

const browser = (): VoiceDeps => {
  let el: HTMLAudioElement | null = null;
  return {
    mic: () => {
      if (!navigator.mediaDevices?.getUserMedia) return Promise.reject(new DOMException('', 'NotSupportedError'));
      return navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: false,
      });
    },
    connect: () => new RTCPeerConnection(ICE),
    speaker: (stream) => {
      if (!stream) {
        el?.pause();
        if (el) el.srcObject = null;
        el = null;
        return;
      }
      const audio = (el ??= new Audio());
      audio.srcObject = stream;
      // Some browsers want one more tap before they play sound.
      audio.play().catch(() => window.addEventListener('pointerdown', () => void audio.play().catch(() => {}), { once: true }));
    },
  };
};

function micProblem(e: unknown): string {
  switch ((e as { name?: string } | null)?.name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'Your microphone is blocked. Allow it in the browser’s site settings, then try again.';
    case 'NotFoundError':
      return 'No microphone was found.';
    case 'NotReadableError':
      return 'Another app is using your microphone.';
    default:
      return 'This browser can’t make voice calls here.';
  }
}

const OFF: VoiceSnap = { status: 'off', micOn: true, since: null, note: null };

export class VoiceCall extends Store<VoiceSnap> {
  private me: 'out' | 'opening' | 'in' = 'out';
  private them = false;
  private stream: MediaStream | null = null;
  private pc: RTCPeerConnection | null = null;
  private early: RTCIceCandidateInit[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** Goes up whenever a call ends, so late answers from the browser are ignored. */
  private round = 0;
  private mayRing = limiter(5, 60_000);

  constructor(
    private host: boolean,
    private send: (m: VoiceMsg) => void,
    /** True while the player has muted their opponent: calls are turned down. */
    private blocked: () => boolean,
    private deps: VoiceDeps = browser(),
  ) {
    super(OFF);
  }

  /** Call the opponent, or answer their call. */
  async join() {
    if (this.me !== 'out') return;
    const round = ++this.round;
    this.me = 'opening';
    this.show({ note: null });
    let stream: MediaStream;
    try {
      stream = await this.deps.mic();
    } catch (e) {
      if (round !== this.round) return;
      this.me = 'out';
      this.show({ note: micProblem(e) });
      return;
    }
    if (round !== this.round) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    this.stream = stream;
    this.me = 'in';
    this.send({ k: 'join' });
    if (this.them) this.connect();
    else this.after(RING_MS, 'No answer.');
    this.show();
  }

  /** Hang up, cancel, or decline. */
  leave(note: string | null = null) {
    if (this.me === 'in' || this.them) this.send({ k: 'leave' });
    this.drop(note);
  }

  /** End the call on this side only: the other player is gone. */
  drop(note: string | null = null) {
    this.round++;
    clearTimeout(this.timer);
    this.me = 'out';
    this.them = false;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    if (this.pc) {
      this.pc.onconnectionstatechange = this.pc.onicecandidate = this.pc.ontrack = null;
      this.pc.close();
      this.pc = null;
      this.deps.speaker(null);
    }
    this.early = [];
    this.set({ ...OFF, note });
  }

  setMic(on: boolean) {
    this.stream?.getAudioTracks().forEach((t) => (t.enabled = on));
    this.set({ micOn: on });
  }

  clearNote() {
    if (this.snap.note) this.set({ note: null });
  }

  receive(raw: unknown) {
    if (typeof raw !== 'object' || raw === null) return;
    const m = raw as VoiceMsg;
    switch (m.k) {
      case 'join':
        if (this.them) return;
        if (this.me === 'out' && (this.blocked() || !this.mayRing())) return this.send({ k: 'leave' });
        this.them = true;
        if (this.me === 'in') this.connect();
        this.show();
        break;
      case 'leave': {
        const { status } = this.snap;
        if (this.me === 'in') this.send({ k: 'bye' });
        this.drop(status === 'calling' ? 'They can’t talk right now.' : status === 'incoming' ? 'You missed a call.' : status === 'off' ? this.snap.note : 'Call ended.');
        break;
      }
      case 'bye':
        if (this.me !== 'out') return;
        this.them = false;
        this.show();
        break;
      case 'sdp':
      case 'ice':
        this.negotiate(m).catch(() => this.pc && this.leave('The call couldn’t connect.'));
        break;
    }
  }

  private show(patch: Partial<VoiceSnap> = {}) {
    const status =
      this.me === 'opening' ? 'opening'
      : this.me === 'out' ? (this.them ? 'incoming' : 'off')
      : !this.them ? 'calling'
      : this.snap.since ? 'live'
      : 'connecting';
    this.set({ status, ...patch });
  }

  private after(ms: number, note: string) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.leave(note), ms);
  }

  private connect() {
    this.after(CONNECT_MS, 'The call couldn’t connect. One of your networks may be blocking it.');
    const pc = (this.pc = this.deps.connect());
    for (const t of this.stream!.getAudioTracks()) pc.addTrack(t, this.stream!);
    pc.ontrack = (e) => {
      if (e.track.kind === 'audio') this.deps.speaker(e.streams[0] ?? new MediaStream([e.track]));
    };
    pc.onicecandidate = (e) => {
      if (e.candidate) this.send({ k: 'ice', c: e.candidate.toJSON() });
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') {
        clearTimeout(this.timer);
        if (!this.snap.since) this.show({ status: 'live', since: Date.now() });
      } else if (pc.connectionState === 'failed') {
        this.leave(this.snap.since ? 'The call was cut off.' : 'The call couldn’t connect. One of your networks may be blocking it.');
      }
    };
    if (this.host) this.describe(pc, 'offer').catch(() => this.pc === pc && this.leave('The call couldn’t connect.'));
  }

  private async describe(pc: RTCPeerConnection, type: 'offer' | 'answer') {
    const d = type === 'offer' ? await pc.createOffer() : await pc.createAnswer();
    if (this.pc !== pc) return;
    await pc.setLocalDescription(d);
    if (this.pc === pc) this.send({ k: 'sdp', type, sdp: d.sdp ?? '' });
  }

  private async negotiate(m: Extract<VoiceMsg, { k: 'sdp' | 'ice' }>) {
    const pc = this.pc;
    if (!pc) return;
    if (m.k === 'ice') {
      if (typeof m.c !== 'object' || m.c === null) return;
      if (!pc.remoteDescription) {
        if (this.early.length < MAX_ICE) this.early.push(m.c);
        return;
      }
      // One unusable route is no reason to end the call.
      await pc.addIceCandidate(m.c).catch(() => {});
      return;
    }
    // The host only ever offers and the guest only ever answers.
    if (m.type !== (this.host ? 'answer' : 'offer') || typeof m.sdp !== 'string' || m.sdp.length > MAX_SDP) return;
    if (pc.remoteDescription) return;
    await pc.setRemoteDescription({ type: m.type, sdp: m.sdp });
    if (this.pc !== pc) return;
    for (const c of this.early.splice(0)) await pc.addIceCandidate(c).catch(() => {});
    if (!this.host && this.pc === pc) await this.describe(pc, 'answer');
  }
}
