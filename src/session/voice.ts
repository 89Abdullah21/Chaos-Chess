import { limiter } from './chat';
import { Store } from './store';
import { VoiceLink, browserVoice, micProblem, type LinkMsg, type VoiceDeps } from './voiceLink';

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
  | LinkMsg;

export interface VoiceSnap {
  status: 'off' | 'opening' | 'calling' | 'incoming' | 'connecting' | 'live';
  micOn: boolean;
  /** When the call was connected. */
  since: number | null;
  /** Why there is no call, when that needs saying. */
  note: string | null;
}

const RING_MS = 40_000;
const OFF: VoiceSnap = { status: 'off', micOn: true, since: null, note: null };

export class VoiceCall extends Store<VoiceSnap> {
  private me: 'out' | 'opening' | 'in' = 'out';
  private them = false;
  private stream: MediaStream | null = null;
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
    this.link?.close();
    this.link = null;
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
        this.link?.receive(m);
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
    clearTimeout(this.timer);
    this.link = new VoiceLink(this.host, this.stream!, this.send, this.deps, {
      live: () => this.show({ status: 'live', since: Date.now() }),
      fail: (wasLive) =>
        this.leave(wasLive ? 'The call was cut off.' : 'The call couldn’t connect. One of your networks may be blocking it.'),
    });
  }
}
