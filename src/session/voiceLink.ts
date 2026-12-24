import { ICE } from '../net/ice';

/** What two browsers tell each other to set up a voice connection. */
export type LinkMsg =
  | { k: 'sdp'; type: 'offer' | 'answer'; sdp: string }
  | { k: 'ice'; c: RTCIceCandidateInit };

export interface VoiceDeps {
  mic(): Promise<MediaStream>;
  connect(): RTCPeerConnection;
  /** Plays someone's voice until the returned function is called. */
  speaker(stream: MediaStream): () => void;
}

const CONNECT_MS = 20_000;
const MAX_SDP = 20_000;
const MAX_ICE = 100;

export const browserVoice: VoiceDeps = {
  mic: () => {
    if (!navigator.mediaDevices?.getUserMedia) return Promise.reject(new DOMException('', 'NotSupportedError'));
    return navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false,
    });
  },
  connect: () => new RTCPeerConnection(ICE),
  speaker: (stream) => {
    const audio = new Audio();
    let stopped = false;
    const start = () => void (stopped || audio.play().catch(() => {}));
    audio.srcObject = stream;
    // Some browsers want one more tap before they play sound.
    audio.play().catch(() => window.addEventListener('pointerdown', start, { once: true }));
    return () => {
      stopped = true;
      window.removeEventListener('pointerdown', start);
      audio.pause();
      audio.srcObject = null;
    };
  },
};

export function micProblem(e: unknown): string {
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

/**
 * The connection to one other player's voice. One side offers and the other
 * answers; which is which is agreed beforehand, so they never collide.
 */
export class VoiceLink {
  private pc: RTCPeerConnection | null;
  private early: RTCIceCandidateInit[] = [];
  private timer: ReturnType<typeof setTimeout>;
  private live = false;
  private silence: (() => void) | null = null;

  constructor(
    private offerer: boolean,
    stream: MediaStream,
    private send: (m: LinkMsg) => void,
    deps: VoiceDeps,
    private on: { live: () => void; fail: (wasLive: boolean) => void },
  ) {
    const pc = (this.pc = deps.connect());
    this.timer = setTimeout(() => this.fail(), CONNECT_MS);
    for (const t of stream.getAudioTracks()) pc.addTrack(t, stream);
    pc.ontrack = (e) => {
      if (e.track.kind !== 'audio') return;
      this.silence?.();
      this.silence = deps.speaker(e.streams[0] ?? new MediaStream([e.track]));
    };
    pc.onicecandidate = (e) => {
      if (e.candidate) this.send({ k: 'ice', c: e.candidate.toJSON() });
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed') this.fail();
      else if (pc.connectionState === 'connected' && !this.live) {
        clearTimeout(this.timer);
        this.live = true;
        this.on.live();
      }
    };
    if (offerer) this.describe(pc, 'offer').catch(() => this.fail());
  }

  receive(m: LinkMsg) {
    this.negotiate(m).catch(() => this.fail());
  }

  close() {
    clearTimeout(this.timer);
    this.silence?.();
    this.silence = null;
    if (!this.pc) return;
    this.pc.onconnectionstatechange = this.pc.onicecandidate = this.pc.ontrack = null;
    this.pc.close();
    this.pc = null;
  }

  private fail() {
    if (!this.pc) return;
    this.close();
    this.on.fail(this.live);
  }

  private async describe(pc: RTCPeerConnection, type: 'offer' | 'answer') {
    const d = type === 'offer' ? await pc.createOffer() : await pc.createAnswer();
    if (this.pc !== pc) return;
    await pc.setLocalDescription(d);
    if (this.pc === pc) this.send({ k: 'sdp', type, sdp: d.sdp ?? '' });
  }

  private async negotiate(m: LinkMsg) {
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
    if (m.k !== 'sdp' || m.type !== (this.offerer ? 'answer' : 'offer') || typeof m.sdp !== 'string' || m.sdp.length > MAX_SDP) return;
    if (pc.remoteDescription) return;
    await pc.setRemoteDescription({ type: m.type, sdp: m.sdp });
    if (this.pc !== pc) return;
    for (const c of this.early.splice(0)) await pc.addIceCandidate(c).catch(() => {});
    if (!this.offerer && this.pc === pc) await this.describe(pc, 'answer');
  }
}
