import { iceConfig, refreshIce } from '../net/ice';
import { openRelayVoice, warmRelayVoice, type RelayPeer, type RelayVoice } from '../voice/relayAudio';
import type { RelayMsg } from '../voice/relaySession';

/** What two browsers tell each other to set up a voice connection. */
export type LinkMsg =
  | { k: 'sdp'; type: 'offer' | 'answer'; sdp: string }
  | { k: 'ice'; c: RTCIceCandidateInit }
  /** Whether the sender cannot use the direct route right now, so both should use the relay. */
  | { k: 'via'; relay: boolean }
  | RelayMsg;

/** How the sound is travelling: straight between the two browsers, or through the relay. */
export type Path = 'direct' | 'relay';

export interface VoiceDeps {
  mic(): Promise<MediaStream>;
  connect(): RTCPeerConnection;
  /** Plays someone's voice until the returned function is called. */
  speaker(stream: MediaStream): () => void;
  /** The back-up route for sound. `me`: this player's number among the `seats` in the room. */
  relay?(me: number, seats: number, stream: MediaStream): RelayVoice | null;
  /** Get the back-up route ready ahead of a call. Call the result if no call follows. */
  prepare?(me: number, seats: number): () => void;
}

const CONNECT_MS = 20_000;
/**
 * With a relay to fall back on, a call gets longer to connect: the public relay
 * can take a good few seconds to start passing sound between two players who
 * reached it through different data centres.
 */
const RELAY_CONNECT_MS = 30_000;
/** How long the direct route gets before the relay carries the call meanwhile. */
const HEAD_START_MS = 1500;
/** How long a call that was working may be without any route before it is given up. */
const LOST_MS = 20_000;
const MAX_SDP = 20_000;
const MAX_ICE = 100;

export const browserVoice: VoiceDeps = {
  mic: () => {
    if (!navigator.mediaDevices?.getUserMedia) return Promise.reject(new DOMException('', 'NotSupportedError'));
    void refreshIce();
    return navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false,
    });
  },
  connect: () => new RTCPeerConnection(iceConfig()),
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

/** Voice for an online room: direct where possible, through the room's relay where not. */
export function roomVoice(code: string): VoiceDeps {
  // Asked for as the room opens, so the answer is in by the time anyone calls.
  void refreshIce();
  return {
    ...browserVoice,
    relay: (me, seats, stream) => openRelayVoice(code, me, seats, stream),
    prepare: (me, seats) => warmRelayVoice(code, me, seats),
  };
}

/**
 * The connection to one other player's voice. It tries to connect the two
 * browsers directly: one side offers and the other answers; which is which is
 * agreed beforehand, so they never collide. Where the networks do not allow
 * that, the relay carries the sound instead. Each side tells the other when it
 * has no direct route, and both then switch together.
 */
export class VoiceLink {
  private pc: RTCPeerConnection | null;
  private early: RTCIceCandidateInit[] = [];
  private direct: 'trying' | 'up' | 'down' | 'dead' = 'trying';
  private relay: RelayPeer | null;
  private relayUp = false;
  private waited = false;
  /** Whether each side has said it has no direct route. */
  private mine = false;
  private theirs = false;
  private path: Path | null = null;
  private wasLive = false;
  private heard: MediaStream | null = null;
  private silence: (() => void) | null = null;
  private headStart: ReturnType<typeof setTimeout>;
  private giveUp: ReturnType<typeof setTimeout>;
  private lost: ReturnType<typeof setTimeout> | undefined;
  private closed = false;

  constructor(
    private offerer: boolean,
    stream: MediaStream,
    private send: (m: LinkMsg) => void,
    private deps: VoiceDeps,
    /** `path` reports the route in use, or null while there is none; `fail` means the link has been given up. */
    private on: { path: (p: Path | null) => void; fail: (wasLive: boolean) => void },
    /** The call's relay and the other player's number on it, where there is one. */
    relay?: RelayVoice | null,
    peer = 0,
  ) {
    this.headStart = setTimeout(() => {
      this.waited = true;
      this.update();
    }, HEAD_START_MS);
    this.relay =
      relay?.peer(peer, send, (up) => {
        this.relayUp = up;
        this.update();
      }) ?? null;
    this.giveUp = setTimeout(() => this.fail(), this.relay ? RELAY_CONNECT_MS : CONNECT_MS);
    this.pc = this.open(stream);
    // A browser that cannot connect directly at all still has the relay.
    if (!this.pc) queueMicrotask(() => this.directDied());
    else if (offerer) this.describe(this.pc, 'offer').catch(() => this.directDied());
  }

  private open(stream: MediaStream): RTCPeerConnection | null {
    let pc: RTCPeerConnection | undefined;
    try {
      pc = this.deps.connect();
      for (const t of stream.getAudioTracks()) pc.addTrack(t, stream);
    } catch {
      pc?.close();
      return null;
    }
    const made = pc;
    made.ontrack = (e) => {
      if (e.track.kind !== 'audio') return;
      this.heard = e.streams[0] ?? new MediaStream([e.track]);
      this.hear(false);
      this.hear(this.path === 'direct');
    };
    made.onicecandidate = (e) => {
      if (e.candidate) this.send({ k: 'ice', c: e.candidate.toJSON() });
    };
    // Older browsers only report the state of the route, not of the whole connection.
    made.onconnectionstatechange = made.oniceconnectionstatechange = () => {
      const ice = made.iceConnectionState;
      const s = made.connectionState ?? (ice === 'completed' ? 'connected' : ice);
      if (s === 'failed' || s === 'closed') return this.directDied();
      this.direct = s === 'connected' ? 'up' : this.direct === 'trying' ? 'trying' : 'down';
      this.update();
    };
    return made;
  }

  receive(m: LinkMsg) {
    if (this.closed) return;
    if (m.k === 'via') {
      this.theirs = m.relay === true;
      this.update();
    } else if (m.k === 'rk' || m.k === 'rs') this.relay?.receive(m);
    else this.negotiate(m).catch(() => this.directDied());
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.headStart);
    clearTimeout(this.giveUp);
    clearTimeout(this.lost);
    this.hear(false);
    this.relay?.close();
    this.endDirect();
  }

  /** Work out which route to use now, and say so if it changed. */
  private update() {
    if (this.closed) return;
    const mine = !!this.relay && (this.direct === 'down' || this.direct === 'dead' || (this.direct === 'trying' && this.waited));
    if (mine !== this.mine) {
      this.mine = mine;
      this.send({ k: 'via', relay: mine });
    }
    const path = this.relayUp && (mine || this.theirs) ? 'relay' : this.direct === 'up' ? 'direct' : null;
    // With no relay to wait for, a dead direct route is the end.
    if (!path && this.direct === 'dead' && !this.relay) return this.fail();
    if (path === this.path) return;
    this.path = path;
    this.relay?.use(path === 'relay');
    this.hear(path === 'direct');
    clearTimeout(this.lost);
    if (path) {
      this.wasLive = true;
      clearTimeout(this.giveUp);
    } else if (this.relay) this.lost = setTimeout(() => this.fail(), LOST_MS);
    this.on.path(path);
  }

  /** Play the sound that arrives directly, or stop playing it. */
  private hear(on: boolean) {
    if (on && this.heard && !this.silence) this.silence = this.deps.speaker(this.heard);
    else if (!on && this.silence) {
      this.silence();
      this.silence = null;
    }
  }

  private endDirect() {
    if (!this.pc) return;
    this.pc.onconnectionstatechange = this.pc.oniceconnectionstatechange = this.pc.onicecandidate = this.pc.ontrack = null;
    this.pc.close();
    this.pc = null;
  }

  private directDied() {
    if (this.closed || this.direct === 'dead') return;
    this.direct = 'dead';
    this.endDirect();
    this.update();
  }

  private fail() {
    if (this.closed) return;
    this.close();
    this.on.fail(this.wasLive);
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
