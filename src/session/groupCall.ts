import { ORDER, type P4 } from '../engine4/engine4';
import { limiter } from './chat';
import { Store } from './store';
import type { RelayVoice } from '../voice/relayAudio';
import { MIC_LOST, Mic } from './mic';
import { LastingLink, browserVoice, type AttemptMsg, type Path, type VoiceDeps } from './voiceLink';

/**
 * Voice for a 4-player room. It starts by itself with the game and lasts until
 * the player leaves; each can turn off their own microphone, and their speaker.
 * Everyone who is in is connected to everyone else who is: directly where their networks allow it,
 * through the relay where they do not. The host keeps the list of who is in and
 * passes set-up messages along, but the voices never go through it.
 *
 * Every visit gets a fresh number, so messages left over from an earlier visit
 * can be told apart and ignored.
 */
export type ToHub =
  | { k: 'join' }
  | { k: 'leave' }
  /** `a` and `b` are the sender's and receiver's visit numbers. */
  | { k: 'signal'; to: P4; a: number; b: number; s: AttemptMsg };

export type FromHub =
  | { k: 'members'; list: { c: P4; id: number }[] }
  | { k: 'signal'; from: P4; a: number; b: number; s: AttemptMsg };

const isP4 = (x: unknown): x is P4 => (ORDER as unknown[]).includes(x);
const isRec = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null;

/* ------------------------------------------------------------------ */
/* Host side: who is in, and passing messages along                    */
/* ------------------------------------------------------------------ */

const MAX_SIGNAL = 25_000;

export class VoiceHub {
  private members = new Map<P4, number>();
  private nextId = 1;
  private limits = new Map<P4, { join: () => boolean; signal: () => boolean }>();

  constructor(private deliver: (to: P4, m: FromHub) => void) {}

  /** `everyone`: the seats that have a person in them. */
  receive(from: P4, raw: unknown, everyone: P4[]) {
    if (!isRec(raw)) return;
    const m = raw as ToHub;
    let may = this.limits.get(from);
    if (!may) this.limits.set(from, (may = { join: limiter(8, 60_000), signal: limiter(400, 10_000) }));
    if (m.k === 'join') {
      if (!may.join()) return;
      this.members.set(from, this.nextId++);
      this.announce(everyone);
    } else if (m.k === 'leave') this.remove(from, everyone);
    else if (m.k === 'signal') {
      if (!isP4(m.to) || m.to === from || m.a !== this.members.get(from) || m.b !== this.members.get(m.to)) return;
      if (!isRec(m.s) || !may.signal() || JSON.stringify(m.s).length > MAX_SIGNAL) return;
      this.deliver(m.to, { k: 'signal', from, a: m.a, b: m.b, s: m.s });
    }
  }

  remove(c: P4, everyone: P4[]) {
    if (this.members.delete(c)) this.announce(everyone);
  }

  /** Tell a newcomer to the room who is in the call. */
  greet(c: P4) {
    this.deliver(c, this.list());
  }

  private list(): FromHub {
    return { k: 'members', list: [...this.members].map(([c, id]) => ({ c, id })) };
  }

  private announce(everyone: P4[]) {
    for (const c of everyone) this.deliver(c, this.list());
  }
}

/* ------------------------------------------------------------------ */
/* Each player's side                                                  */
/* ------------------------------------------------------------------ */

export interface GroupSnap {
  status: 'off' | 'opening' | 'joining' | 'in';
  micOn: boolean;
  speakerOn: boolean;
  /** Everyone in the call, this player included. */
  members: P4[];
  /** How the connection to each of the others is doing. One that failed is tried again after a while. */
  peers: Partial<Record<P4, 'connecting' | 'live' | 'failed'>>;
  /** How the sound is travelling to and from each of the others who is connected. */
  paths: Partial<Record<P4, Path>>;
  note: string | null;
}

/** How long the host gets to answer before being asked again. */
const JOIN_MS = 10_000;

export class GroupCall extends Store<GroupSnap> {
  private mic: Mic;
  private relay: RelayVoice | null = null;
  /** Lets go of the relay connection that is kept ready until the voice chat starts. */
  private cool: (() => void) | null = null;
  private closed = false;
  private links = new Map<P4, { mine: number; theirs: number; link: LastingLink }>();
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private me: P4,
    private send: (m: ToHub) => void,
    private deps: VoiceDeps = browserVoice,
  ) {
    super({ status: 'off', micOn: true, speakerOn: true, members: [], peers: {}, paths: {}, note: null });
    this.mic = new Mic(deps, () => this.set({ micOn: false, note: MIC_LOST }));
    this.standby();
  }

  /** The game has started. Does nothing if voice is on already, as in a rematch. */
  async start() {
    if (this.snap.status !== 'off' || this.closed || this.deps.possible?.() === false) return;
    this.set({ status: 'opening', note: null });
    const problem = await this.mic.open();
    if (problem === undefined) return;
    // Without a microphone, this player can still listen.
    if (problem) this.set({ micOn: false, note: problem });
    // It takes over the connection that was kept ready.
    this.relay = this.deps.relay?.(ORDER.indexOf(this.me), ORDER.length, this.mic.stream) ?? null;
    this.relay?.speaker(this.snap.speakerOn);
    this.standby();
    this.set({ status: 'joining' });
    this.askIn();
  }

  private askIn() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.askIn(), JOIN_MS);
    this.send({ k: 'join' });
  }

  /** This player is leaving the game, or has nobody left to talk to. */
  leave() {
    const { status, members } = this.snap;
    if (status === 'off') return;
    this.hangUp(members.filter((c) => c !== this.me));
    if (status !== 'opening') this.send({ k: 'leave' });
  }

  /** The room is gone: end everything on this side. */
  drop() {
    this.hangUp([]);
  }

  /** The game is over for this player: end voice and let go of the relay. */
  close() {
    this.closed = true;
    this.drop();
  }

  /** Turning it on without a microphone asks for one again. */
  async setMic(on: boolean) {
    if (!on || !this.joined() || this.mic.stream) {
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
    for (const { link } of this.links.values()) link.restart();
  }

  /** Hear the others, or not. They are not told. */
  setSpeaker(speakerOn: boolean) {
    this.set({ speakerOn });
    this.relay?.speaker(speakerOn);
    for (const { link } of this.links.values()) link.setSpeaker(speakerOn);
  }

  clearNote() {
    if (this.snap.note) this.set({ note: null });
  }

  receive(raw: unknown) {
    if (!isRec(raw)) return;
    const m = raw as FromHub;
    if (m.k === 'members' && Array.isArray(m.list)) {
      const list = m.list.filter((x) => isRec(x) && isP4(x.c) && Number.isInteger(x.id)).slice(0, ORDER.length);
      this.sync(list);
    } else if (m.k === 'signal' && isRec(m.s)) {
      const l = this.links.get(m.from);
      if (l && l.theirs === m.a && l.mine === m.b) l.link.receive(m.s);
    }
  }

  private joined() {
    return this.snap.status === 'joining' || this.snap.status === 'in';
  }

  private hangUp(members: P4[]) {
    clearTimeout(this.timer);
    for (const { link } of this.links.values()) link.close();
    this.links.clear();
    this.relay?.close();
    this.relay = null;
    this.mic.close();
    this.standby();
    this.set({ status: 'off', micOn: true, speakerOn: true, members, peers: {}, paths: {}, note: null });
  }

  /**
   * Until voice starts, keep a connection to the relay ready. A new connection
   * can take the relay many seconds to start passing sound; one opened with the
   * room has long settled by the time the game begins.
   */
  private standby() {
    if (!this.closed && !this.relay) this.cool ??= this.deps.prepare?.(ORDER.indexOf(this.me), ORDER.length) ?? null;
    else {
      this.cool?.();
      this.cool = null;
    }
  }

  private peer(c: P4, state: 'connecting' | 'live' | 'failed', path: Path | null = null) {
    const paths = { ...this.snap.paths };
    if (path) paths[c] = path;
    else delete paths[c];
    // One that failed keeps saying so while it is tried again.
    if (state === 'connecting' && this.snap.peers[c] === 'failed') state = 'failed';
    this.set({ peers: { ...this.snap.peers, [c]: state }, paths });
  }

  /** Match the connections to the list of who is in. */
  private sync(list: { c: P4; id: number }[]) {
    const members = ORDER.filter((c) => list.some((x) => x.c === c));
    const mine = list.find((x) => x.c === this.me)?.id;
    if (!this.joined() || mine === undefined) {
      // Not in it, or the list was sent before the host heard we joined.
      this.set({ members: members.filter((c) => c !== this.me) });
      return;
    }
    clearTimeout(this.timer);
    const peers = { ...this.snap.peers };
    const paths = { ...this.snap.paths };
    for (const [c, l] of this.links) {
      if (l.mine === mine && list.some((x) => x.c === c && x.id === l.theirs)) continue;
      l.link.close();
      this.links.delete(c);
      delete peers[c];
      delete paths[c];
    }
    const fresh = list.filter((x) => x.c !== this.me && !this.links.has(x.c));
    for (const { c } of fresh) {
      peers[c] = 'connecting';
      delete paths[c];
    }
    this.set({ status: 'in', members, peers, paths });
    for (const { c, id } of fresh) {
      const link = new LastingLink(
        // Whoever sits earlier in the turn order makes the offer.
        ORDER.indexOf(this.me) < ORDER.indexOf(c),
        () => ({ stream: this.mic.stream, relay: this.relay, speakerOn: this.snap.speakerOn }),
        (s) => this.send({ k: 'signal', to: c, a: mine, b: id, s }),
        this.deps,
        { path: (p) => this.peer(c, p ? 'live' : 'connecting', p), trouble: () => this.peer(c, 'failed') },
        ORDER.indexOf(c),
      );
      this.links.set(c, { mine, theirs: id, link });
    }
  }
}
