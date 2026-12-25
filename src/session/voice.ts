import { MIC_LOST, Mic } from './mic';
import { Store } from './store';
import type { RelayVoice } from '../voice/relayAudio';
import { LastingLink, browserVoice, type AttemptMsg, type Path, type VoiceDeps } from './voiceLink';

/**
 * Voice between the two players, both ways at once. It starts by itself when
 * the game does and lasts until somebody leaves: there is nothing to answer or
 * hang up. Each player can turn off their own microphone, and their speaker.
 *
 * Sound goes straight from browser to browser where their networks allow it
 * and through the relay where they do not; the game connection only carries
 * the set-up messages below. Each player says when they are in, and once both
 * are, the host's browser makes the connection.
 */
export type VoiceMsg = { k: 'join' } | { k: 'leave' } | AttemptMsg;

export interface VoiceSnap {
  /** `waiting`: ready on this side, but the other player is not in yet. */
  status: 'off' | 'opening' | 'waiting' | 'connecting' | 'live';
  micOn: boolean;
  speakerOn: boolean;
  /** How the sound is travelling; null while it has no route. */
  path: Path | null;
  /** The last attempt to connect failed, and another will follow. */
  trouble: boolean;
  /** Something the player should know, such as why their microphone is off. */
  note: string | null;
}

const OFF: VoiceSnap = { status: 'off', micOn: true, speakerOn: true, path: null, trouble: false, note: null };

export class VoiceCall extends Store<VoiceSnap> {
  private me: 'out' | 'opening' | 'in' = 'out';
  private them = false;
  private mic: Mic;
  private relay: RelayVoice | null = null;
  /** Lets go of the relay connection that is kept ready until the voice chat starts. */
  private cool: (() => void) | null = null;
  private closed = false;
  private link: LastingLink | null = null;

  constructor(
    private host: boolean,
    private send: (m: VoiceMsg) => void,
    private deps: VoiceDeps = browserVoice,
  ) {
    super(OFF);
    this.mic = new Mic(deps, () => this.set({ micOn: false, note: MIC_LOST }));
    this.standby();
  }

  /** The game has started. Does nothing if voice is on already, as in a rematch. */
  async start() {
    if (this.me !== 'out' || this.closed || this.deps.possible?.() === false) return;
    this.me = 'opening';
    this.show({ note: null });
    const problem = await this.mic.open();
    if (problem === undefined) return;
    // Without a microphone, this player can still listen.
    if (problem) this.set({ micOn: false, note: problem });
    // It takes over the connection that was kept ready.
    this.relay = this.deps.relay?.(this.host ? 0 : 1, 2, this.mic.stream) ?? null;
    this.relay?.speaker(this.snap.speakerOn);
    this.standby();
    this.me = 'in';
    this.send({ k: 'join' });
    if (this.them) this.connect();
    this.show();
  }

  /** This player is leaving the game. */
  leave() {
    if (this.me === 'in') this.send({ k: 'leave' });
    this.drop();
  }

  /** The other player is gone: end voice on this side. */
  drop() {
    this.me = 'out';
    this.them = false;
    this.mic.close();
    this.link?.close();
    this.link = null;
    this.relay?.close();
    this.relay = null;
    this.standby();
    this.set(OFF);
  }

  /** The game is over for this player: end voice and let go of the relay. */
  close() {
    this.closed = true;
    this.drop();
  }

  /** Turning it on without a microphone asks for one again. */
  async setMic(on: boolean) {
    if (!on || this.me !== 'in' || this.mic.stream) {
      this.mic.set(on);
      this.set({ micOn: on, note: null });
      return;
    }
    if (this.mic.asking) return;
    this.mic.set(true);
    const problem = await this.mic.open();
    if (problem === undefined) return;
    this.set({ micOn: !problem, note: problem });
    if (problem) return;
    this.relay?.mic(this.mic.stream!);
    this.link?.restart();
  }

  /** Hear the other player, or not. They are not told. */
  setSpeaker(speakerOn: boolean) {
    this.set({ speakerOn });
    this.relay?.speaker(speakerOn);
    this.link?.setSpeaker(speakerOn);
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
        this.them = true;
        if (this.me === 'in') this.connect();
        this.show();
        break;
      case 'leave':
        this.them = false;
        this.link?.close();
        this.link = null;
        this.show({ path: null, trouble: false });
        break;
      default:
        this.link?.receive(m);
    }
  }

  private show(patch: Partial<VoiceSnap> = {}) {
    const path = patch.path === undefined ? this.snap.path : patch.path;
    const status =
      this.me === 'out' ? 'off'
      : this.me === 'opening' ? 'opening'
      : !this.them ? 'waiting'
      : path ? 'live'
      : 'connecting';
    this.set({ ...patch, status });
  }

  /**
   * Until voice starts, keep a connection to the relay ready. A new connection
   * can take the relay many seconds to start passing sound; one opened with the
   * room has long settled by the time the game begins.
   */
  private standby() {
    if (!this.closed && !this.relay) this.cool ??= this.deps.prepare?.(this.host ? 0 : 1, 2) ?? null;
    else {
      this.cool?.();
      this.cool = null;
    }
  }

  private connect() {
    this.link = new LastingLink(
      this.host,
      () => ({ stream: this.mic.stream, relay: this.relay, speakerOn: this.snap.speakerOn }),
      this.send,
      this.deps,
      {
        path: (path) => this.show(path ? { path, trouble: false } : { path }),
        trouble: () => this.show({ trouble: true }),
      },
      this.host ? 1 : 0,
    );
  }
}
