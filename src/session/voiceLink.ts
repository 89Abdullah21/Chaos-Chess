import { iceConfig, refreshIce } from '../net/ice';
import { openRelayVoice, warmRelayVoice, type RelayPeer, type RelayVoice } from '../voice/relayAudio';
import type { RelayMsg } from '../voice/relaySession';
import { limiter } from './chat';

/** What two browsers tell each other to set up a voice connection. */
export type LinkMsg =
  | { k: 'sdp'; type: 'offer' | 'answer'; sdp: string }
  | { k: 'ice'; c: RTCIceCandidateInit | RTCIceCandidateInit[] }
  /** Whether the sender cannot use the direct route right now, so both should use the relay. */
  | { k: 'via'; relay: boolean }
  /** The sender has started this connection afresh. */
  | { k: 'again' }
  | RelayMsg;

/** As sent. `n`: which attempt at the connection this belongs to, counting from 1. */
export type AttemptMsg = LinkMsg & { n?: number };

/** How the sound is travelling: straight between the two browsers, or through the relay. */
export type Path = 'direct' | 'relay';

export interface VoiceDeps {
  /** False where there is no browser to talk with. */
  possible?(): boolean;
  mic(): Promise<MediaStream>;
  connect(): RTCPeerConnection;
  /** Plays someone's voice until the returned function is called. */
  speaker(stream: MediaStream): () => void;
  /** The back-up route for sound. `me`: this player's number among the `seats` in the room. No `stream`: they only listen. */
  relay?(me: number, seats: number, stream: MediaStream | null): RelayVoice | null;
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
/**
 * How long to collect this browser's addresses before sending them together. One
 * message each makes a burst, and a public relay carrying the game may lose part
 * of it, which holds up everything behind the lost piece for seconds.
 */
const GATHER_MS = 200;
/** How long to wait before each new attempt after one has failed. The last is repeated for as long as the game goes on. */
const RETRY_MS = [2000, 5000, 10_000, 20_000];
const MAX_ATTEMPTS = 1_000_000;

export const browserVoice: VoiceDeps = {
  possible: () => typeof window !== 'undefined',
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
  /** This browser's addresses that are still to be sent. */
  private found: RTCIceCandidateInit[] = [];
  private gather: ReturnType<typeof setTimeout> | undefined;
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
    /** Null when this player has no microphone and only listens. */
    stream: MediaStream | null,
    private send: (m: LinkMsg) => void,
    private deps: VoiceDeps,
    /** `path` reports the route in use, or null while there is none; `fail` means the link has been given up. */
    private on: { path: (p: Path | null) => void; fail: (wasLive: boolean) => void },
    /** The call's relay and the other player's number on it, where there is one. */
    relay?: RelayVoice | null,
    peer = 0,
    /** Whether to play what arrives directly. The relay has its own switch. */
    private speakerOn = true,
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

  private open(stream: MediaStream | null): RTCPeerConnection | null {
    let pc: RTCPeerConnection | undefined;
    try {
      pc = this.deps.connect();
      if (stream) for (const t of stream.getAudioTracks()) pc.addTrack(t, stream);
      // Without a microphone the offer still has to ask for the other player's sound.
      else if (this.offerer) pc.addTransceiver('audio', { direction: 'recvonly' });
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
      if (!e.candidate) return;
      this.found.push(e.candidate.toJSON());
      this.gather ??= setTimeout(() => {
        this.gather = undefined;
        this.send({ k: 'ice', c: this.found.splice(0) });
      }, GATHER_MS);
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

  setSpeaker(on: boolean) {
    this.speakerOn = on;
    this.hear(this.path === 'direct');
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
    const play = on && this.speakerOn;
    if (play && this.heard && !this.silence) this.silence = this.deps.speaker(this.heard);
    else if (!play && this.silence) {
      this.silence();
      this.silence = null;
    }
  }

  private endDirect() {
    clearTimeout(this.gather);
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
      const list = (Array.isArray(m.c) ? m.c : [m.c]).slice(0, MAX_ICE).filter((c) => typeof c === 'object' && c !== null);
      if (!pc.remoteDescription) {
        this.early.push(...list.slice(0, MAX_ICE - this.early.length));
        return;
      }
      // One unusable route is no reason to give up on the rest.
      for (const c of list) await pc.addIceCandidate(c).catch(() => {});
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

/** What a link needs from the call it belongs to, as it is at that moment. */
export interface LinkMedia {
  stream: MediaStream | null;
  relay: RelayVoice | null;
  speakerOn: boolean;
}

/**
 * A voice link that lasts as long as the game does. When the connection cannot
 * be made, or is lost for good, it starts afresh after a moment, again and
 * again. Each attempt has a number, sent with every message, so that both sides
 * move on together and nothing left over from an earlier one is taken for new.
 */
export class LastingLink {
  private link!: VoiceLink;
  private n = 0;
  private fails = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private closed = false;
  private mayRestart = limiter(20, 60_000);

  constructor(
    private offerer: boolean,
    private media: () => LinkMedia,
    private send: (m: AttemptMsg) => void,
    private deps: VoiceDeps,
    /** `trouble`: an attempt has failed, and another will follow. */
    private on: { path: (p: Path | null) => void; trouble: () => void },
    /** The other player's number on the relay. */
    private peer: number,
  ) {
    this.begin(1);
  }

  /** Connect afresh, for example because there is a microphone now. */
  restart() {
    if (!this.closed) this.begin(this.n + 1);
  }

  receive(m: AttemptMsg) {
    if (this.closed) return;
    const n = m.n ?? 1;
    if (!Number.isInteger(n) || n < this.n || n > MAX_ATTEMPTS) return;
    if (n > this.n) {
      if (!this.mayRestart()) return;
      this.begin(n);
    }
    this.link.receive(m);
  }

  setSpeaker(on: boolean) {
    this.link.setSpeaker(on);
  }

  close() {
    this.closed = true;
    clearTimeout(this.timer);
    this.link.close();
  }

  private begin(n: number) {
    clearTimeout(this.timer);
    this.n = n;
    const tell = (m: LinkMsg) => this.send({ ...m, n });
    if (n > 1) {
      this.link.close();
      this.on.path(null);
      tell({ k: 'again' });
    }
    const { stream, relay, speakerOn } = this.media();
    this.link = new VoiceLink(
      this.offerer,
      stream,
      tell,
      this.deps,
      {
        path: (p) => {
          if (p) this.fails = 0;
          this.on.path(p);
        },
        fail: () => {
          this.timer = setTimeout(() => this.begin(n + 1), RETRY_MS[Math.min(this.fails++, RETRY_MS.length - 1)]);
          this.on.path(null);
          this.on.trouble();
        },
      },
      relay,
      this.peer,
      speakerOn,
    );
  }
}
