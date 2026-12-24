import type { Settings } from '../engine/types';
import { Channel, deriveKeys, randomId } from './relay';

/**
 * Matchmaking without a server. Everyone looking for a game with the same rules
 * listens on the same lobby topic of the public relay brokers. Players announce
 * themselves, pair up, and then one of them opens a normal room for the other.
 */
export type MatchFrame =
  /** To everyone: I am looking for a game. */
  | { k: 'seek'; f: string }
  /** The player with the lower id offers and, once accepted, hosts the room. */
  | { k: 'offer' | 'accept' | 'cancel'; f: string; to: string }
  | { k: 'room'; f: string; to: string; code: string };

const SEEK_MS = 2000;
/** Someone who has not announced themselves for this long has stopped looking. */
const STALE_MS = 6000;
const OFFER_MS = 4000;
/** How long an accepted player waits for the room code. */
const ROOM_MS = 25000;
/** After a pairing fails, let others go first. */
const AVOID_MS = 8000;
const MAX_SEEN = 500;

/** Two players can meet when these are equal. Options of switched-off rules don't matter. */
export function matchKey(s: Settings): string {
  return JSON.stringify([
    '2p-v1',
    !!s.randomStart,
    s.shrink ? s.shrinkEvery : 0,
    !!s.secretQueen,
    !!s.sleeperAgent,
    !!(s.sleeperAgent && s.spyHunt),
    s.mines ? s.minesPerPlayer : 0,
  ]);
}

type State =
  | { s: 'seeking' }
  | { s: 'offering' | 'accepted'; peer: string; until: number }
  /** Setting up the actual game; the owner calls resume() if that fails. */
  | { s: 'hosting' | 'joining'; peer: string; code?: string };

export interface PairingEvents {
  /** Open a room for the opponent, then pass its code to sendRoom(). */
  onHost(): void;
  onJoin(code: string): void;
  /** The opponent backed out while the game was being set up. */
  onCancel(): void;
}

/** The pairing rules, separate from the network so they can be tested. */
export class Pairing {
  private state: State = { s: 'seeking' };
  private seen = new Map<string, number>();
  private avoid = new Map<string, number>();
  private lastSeek = -Infinity;

  constructor(
    readonly self: string,
    private out: (f: MatchFrame) => void,
    private events: PairingEvents,
  ) {}

  private seek(now: number) {
    this.lastSeek = now;
    this.out({ k: 'seek', f: this.self });
  }

  private tell(k: 'offer' | 'accept' | 'cancel', to: string) {
    this.out({ k, f: this.self, to });
  }

  /** Offer a game to someone who is looking and whose id says we are the host. */
  private tryOffer(now: number) {
    if (this.state.s !== 'seeking') return;
    const free = [...this.seen].filter(
      ([id, at]) => id > this.self && now - at < STALE_MS && (this.avoid.get(id) ?? 0) <= now,
    );
    if (!free.length) return;
    const peer = free[Math.floor(Math.random() * free.length)][0];
    this.state = { s: 'offering', peer, until: now + OFFER_MS };
    this.tell('offer', peer);
  }

  tick(now = Date.now()) {
    const st = this.state;
    if ((st.s === 'offering' || st.s === 'accepted') && now >= st.until) {
      this.tell('cancel', st.peer);
      this.resume(now);
    } else if (st.s === 'offering') this.tell('offer', st.peer);
    else if (st.s === 'hosting' && st.code) this.sendRoom(st.code);
    if (this.state.s !== 'seeking') return;
    for (const [id, at] of this.seen) if (now - at >= STALE_MS) this.seen.delete(id);
    if (now - this.lastSeek >= SEEK_MS) this.seek(now);
    this.tryOffer(now);
  }

  receive(f: MatchFrame, now = Date.now()) {
    if (f.f === this.self || ('to' in f && f.to !== this.self)) return;
    const st = this.state;
    const isPeer = 'peer' in st && st.peer === f.f;
    switch (f.k) {
      case 'seek':
        // The lobby is public: don't let a flood of made-up players fill memory.
        if (this.seen.size >= MAX_SEEN && !this.seen.has(f.f)) return;
        this.seen.set(f.f, now);
        // Answer newcomers at once: timers are slow in background tabs.
        if (st.s === 'seeking' && f.f < this.self && now - this.lastSeek > 500) this.seek(now);
        this.tryOffer(now);
        break;
      case 'offer':
        if (st.s === 'seeking' && (this.avoid.get(f.f) ?? 0) <= now) {
          this.state = { s: 'accepted', peer: f.f, until: now + ROOM_MS };
          this.tell('accept', f.f);
        } else if (isPeer && st.s === 'accepted') this.tell('accept', f.f);
        else if (!isPeer) this.tell('cancel', f.f);
        break;
      case 'accept':
        if (isPeer && st.s === 'offering') {
          this.state = { s: 'hosting', peer: f.f };
          this.events.onHost();
        } else if (!isPeer) this.tell('cancel', f.f);
        break;
      case 'room':
        if (isPeer && st.s === 'accepted') {
          this.state = { s: 'joining', peer: f.f };
          this.events.onJoin(String(f.code));
        }
        break;
      case 'cancel':
        if (!isPeer) return;
        this.resume(now);
        if (st.s === 'hosting' || st.s === 'joining') this.events.onCancel();
        break;
    }
  }

  sendRoom(code: string) {
    if (this.state.s !== 'hosting') return;
    this.state.code = code;
    this.out({ k: 'room', f: this.self, to: this.state.peer, code });
  }

  /** Back to looking, leaving the last opponent alone for a while. */
  resume(now = Date.now()) {
    if ('peer' in this.state) {
      this.avoid.set(this.state.peer, now + AVOID_MS);
      this.seen.delete(this.state.peer);
    }
    this.state = { s: 'seeking' };
  }

  /** Stop, telling a half-arranged opponent not to wait. */
  abandon() {
    if ('peer' in this.state) this.tell('cancel', this.state.peer);
  }
}

const LOBBY = 'lobby';

/** Pairing over the public relay. */
export class Lobby {
  readonly pairing: Pairing;
  private timer: ReturnType<typeof setInterval>;
  private heard = new Set<string>();

  private constructor(private channel: Channel<MatchFrame & { id: string }>, make: (out: (f: MatchFrame) => void) => Pairing) {
    this.pairing = make((f) => channel.send(LOBBY, { ...f, id: randomId() }));
    this.timer = setInterval(() => channel.ready && this.pairing.tick(), 1000);
    addEventListener('pagehide', this.close);
  }

  static async open(key: string, events: PairingEvents): Promise<Lobby> {
    const keys = await deriveKeys(`match:${key}`);
    let lobby: Lobby | null = null;
    const channel = new Channel<MatchFrame & { id: string }>(
      keys,
      LOBBY,
      (f) => lobby?.receive(f),
      () => lobby?.pairing.tick(),
    );
    lobby = new Lobby(channel, (out) => new Pairing(randomId(), out, events));
    return lobby;
  }

  /** Each message arrives once per broker. */
  private receive(f: MatchFrame & { id: string }) {
    if (typeof f.id !== 'string' || typeof f.k !== 'string' || this.heard.has(f.id)) return;
    if (this.heard.size > 5000) this.heard.clear();
    this.heard.add(f.id);
    this.pairing.receive(f);
  }

  get ready() {
    return this.channel.ready;
  }

  /** Matched: leave the lobby without cancelling. */
  finish() {
    removeEventListener('pagehide', this.close);
    clearInterval(this.timer);
    this.channel.close();
  }

  close = () => {
    this.pairing.abandon();
    this.finish();
  };
}
