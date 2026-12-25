import { limiter } from './chat';
import { Store } from './store';
import type { RelayVoice } from '../voice/relayAudio';
import { VoiceLink, browserVoice, micProblem, type LinkMsg, type Path, type VoiceDeps } from './voiceLink';

/**
 * A voice call between the two players, both ways at once. Sound goes straight
 * from browser to browser where their networks allow it and through the relay
 * where they do not; the game connection only carries the set-up messages
 * below.
 *
 * Each player is simply in the call or not. One joins and the other's screen
 * rings; when both are in, the host's browser makes the connection.
 */
export type VoiceMsg =
  | { k: 'join' }
  | { k: 'leave' }
  /** Confirms a `leave`, in case it crossed with a `join`. */
  | { k: 'bye' }
  | LinkMsg;

export interface VoiceSnap {
  status: 'off' | 'opening' | 'calling' | 'incoming' | 'connecting' | 'live';
  micOn: boolean;
  /** When the call was connected. */
  since: number | null;
  /** How the sound is travelling; null while a connected call has lost its route. */
  path: Path | null;
  /** Why there is no call, when that needs saying. */
  note: string | null;
}

const RING_MS = 40_000;
const OFF: VoiceSnap = { status: 'off', micOn: true, since: null, path: null, note: null };

export class VoiceCall extends Store<VoiceSnap> {
  private me: 'out' | 'opening' | 'in' = 'out';
  private them = false;
  private stream: MediaStream | null = null;
  private relay: RelayVoice | null = null;
  /** Lets go of the relay connection that is kept ready between calls. */
  private cool: (() => void) | null = null;
  private closed = false;
  private link: VoiceLink | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** Goes up whenever a call ends, so late answers from the browser are ignored. */
  private round = 0;
  private mayRing = limiter(5, 60_000);

  constructor(
    private host: boolean,
    private send: (m: VoiceMsg) => void,
    /** True while the player has muted their opponent: calls are turned down. */
    private blocked: () => boolean,
    private deps: VoiceDeps = browserVoice,
  ) {
    super(OFF);
    this.standby();
  }

  /** Call the opponent, or answer their call. */
  async join() {
    if (this.me !== 'out' || this.closed) return;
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
    // It takes over the connection that was kept ready.
    this.relay = this.deps.relay?.(this.host ? 0 : 1, 2, stream) ?? null;
    this.standby();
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
    this.link?.close();
    this.link = null;
    this.relay?.close();
    this.relay = null;
    this.standby();
    this.set({ ...OFF, note });
  }

  /** The game is over for this player: end any call and let go of the relay. */
  close() {
    this.closed = true;
    this.drop();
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
        // They have dropped out, so whatever they sent before this belongs to a call that is over.
        this.them = false;
        if (this.link) {
          this.link.close();
          this.link = null;
          if (this.me === 'in') this.after(RING_MS, 'No answer.');
        }
        this.show({ path: null, since: null });
        break;
      default:
        this.link?.receive(m);
    }
  }

  private show(patch: Partial<VoiceSnap> = {}) {
    const status =
      this.me === 'opening' ? 'opening'
      : this.me === 'out' ? (this.them ? 'incoming' : 'off')
      : !this.them ? 'calling'
      : (patch.since ?? this.snap.since) ? 'live'
      : 'connecting';
    this.set({ ...patch, status });
  }

  /**
   * Between calls, keep a connection to the relay ready. A new connection can
   * take the relay many seconds to start passing sound; one opened when the game
   * began has long settled by the time anyone calls.
   */
  private standby() {
    if (!this.closed && !this.relay) this.cool ??= this.deps.prepare?.(this.host ? 0 : 1, 2) ?? null;
    else {
      this.cool?.();
      this.cool = null;
    }
  }

  private after(ms: number, note: string) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.leave(note), ms);
  }

  private connect() {
    clearTimeout(this.timer);
    this.link = new VoiceLink(
      this.host,
      this.stream!,
      this.send,
      this.deps,
      {
        path: (path) => this.show({ path, since: this.snap.since ?? (path ? Date.now() : null) }),
        fail: (wasLive) =>
          this.leave(wasLive ? 'The call was cut off.' : 'The call couldn’t connect. Check your internet connection and try again.'),
      },
      this.relay,
      this.host ? 1 : 0,
    );
  }
}
