import { ORDER, type P4 } from '../engine4/engine4';
import { limiter } from './chat';
import { Store } from './store';
import type { RelayVoice } from '../voice/relayAudio';
import { VoiceLink, browserVoice, micProblem, type LinkMsg, type Path, type VoiceDeps } from './voiceLink';

/**
 * Voice for a 4-player room. Players drop in and out; everyone who is in is
 * connected to everyone else who is: directly where their networks allow it,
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
  | { k: 'signal'; to: P4; a: number; b: number; s: LinkMsg };

export type FromHub =
  | { k: 'members'; list: { c: P4; id: number }[] }
  | { k: 'signal'; from: P4; a: number; b: number; s: LinkMsg };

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
  /** Everyone in the call, this player included. */
  members: P4[];
  /** How the connection to each of the others is doing. */
  peers: Partial<Record<P4, 'connecting' | 'live' | 'failed'>>;
  /** How the sound is travelling to and from each of the others who is connected. */
  paths: Partial<Record<P4, Path>>;
  note: string | null;
}

const JOIN_MS = 10_000;

export class GroupCall extends Store<GroupSnap> {
  private stream: MediaStream | null = null;
  private relay: RelayVoice | null = null;
  /** Lets go of the relay connection that is kept ready while this player is not in the call. */
  private cool: (() => void) | null = null;
  private closed = false;
  private links = new Map<P4, { mine: number; theirs: number; link: VoiceLink }>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private round = 0;

  constructor(
    private me: P4,
    private send: (m: ToHub) => void,
    private deps: VoiceDeps = browserVoice,
  ) {
    super({ status: 'off', micOn: true, members: [], peers: {}, paths: {}, note: null });
    this.standby();
  }

  async join() {
    if (this.snap.status !== 'off' || this.closed) return;
    const round = ++this.round;
    this.set({ status: 'opening', note: null });
    let stream: MediaStream;
    try {
      stream = await this.deps.mic();
    } catch (e) {
      if (round === this.round) this.set({ status: 'off', note: micProblem(e) });
      return;
    }
    if (round !== this.round) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    this.stream = stream;
    // It takes over the connection that was kept ready.
    this.relay = this.deps.relay?.(ORDER.indexOf(this.me), ORDER.length, stream) ?? null;
    this.standby();
    this.timer = setTimeout(() => this.leave('Couldn’t join voice. Please try again.'), JOIN_MS);
    this.set({ status: 'joining' });
    this.send({ k: 'join' });
  }

  leave(note: string | null = null) {
    const { status, members } = this.snap;
    if (status === 'off') return;
    this.hangUp(note, members.filter((c) => c !== this.me));
    if (status !== 'opening') this.send({ k: 'leave' });
  }

  /** The room is gone: end everything on this side. */
  drop() {
    this.hangUp(null, []);
  }

  /** The game is over for this player: end the call and let go of the relay. */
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

  private hangUp(note: string | null, members: P4[]) {
    this.round++;
    clearTimeout(this.timer);
    for (const { link } of this.links.values()) link.close();
    this.links.clear();
    this.relay?.close();
    this.relay = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.standby();
    this.set({ status: 'off', micOn: true, members, peers: {}, paths: {}, note });
  }

  /**
   * While not in the call, keep a connection to the relay ready. A new connection
   * can take the relay many seconds to start passing sound; one opened when the
   * game began has long settled by the time anyone joins the call.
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
    this.set({ peers: { ...this.snap.peers, [c]: state }, paths });
  }

  /** Match the connections to the list of who is in. */
  private sync(list: { c: P4; id: number }[]) {
    const members = ORDER.filter((c) => list.some((x) => x.c === c));
    const mine = list.find((x) => x.c === this.me)?.id;
    if (!this.stream || mine === undefined) {
      // Out of the call, or the list was sent before the host heard we joined.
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
      const link = new VoiceLink(
        // Whoever sits earlier in the turn order makes the offer.
        ORDER.indexOf(this.me) < ORDER.indexOf(c),
        this.stream,
        (s) => this.send({ k: 'signal', to: c, a: mine, b: id, s }),
        this.deps,
        { path: (p) => this.peer(c, p ? 'live' : 'connecting', p), fail: () => this.peer(c, 'failed') },
        this.relay,
        ORDER.indexOf(c),
      );
      this.links.set(c, { mine, theirs: id, link });
    }
  }
}
