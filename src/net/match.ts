import type { Settings } from '../engine/types';
import { Channel, deriveKeys, randomId } from './relay';

/**
 * Matchmaking without a server. Everyone looking for a game with the same rules
 * listens on the same lobby topic of the public relay brokers. Players announce
 * themselves, pair up, and then one of them opens a normal room for the other.
 *
 * Anyone can listen to the lobby, and a room's code is the key to everything
 * said in that room. So the two players swap public keys as they pair up, and
 * the code travels locked with a secret only the two of them can work out.
 *
 * That keeps listeners out. It does not stop someone who takes part: a player
 * who answers in another's name fast enough can put their own key in between
 * and learn the code too, as nothing here proves who a key belongs to.
 */
export type MatchFrame =
  /** To everyone: I am looking for a game. */
  | { k: 'seek'; f: string }
  /** The player with the lower id offers and, once accepted, hosts the room. `pub`: the sender's public key. */
  | { k: 'offer' | 'accept'; f: string; to: string; pub?: string }
  | { k: 'cancel'; f: string; to: string }
  /** `code`: the room code, locked for the receiver. */
  | { k: 'room'; f: string; to: string; code: string };

/** Locks and unlocks a room code for one opponent, given their public key. Null: it would not open. */
export interface CodeLock {
  /** This player's public key. */
  pub: string;
  seal(code: string, theirPub: string): string | Promise<string>;
  open(box: string, theirPub: string): string | null | Promise<string | null>;
}

/** No locking: for tests of the pairing rules alone. */
const PLAIN: CodeLock = { pub: '', seal: (code) => code, open: (box) => box };

const MAX_PUB = 200;
const MAX_BOX = 400;

/** Carry on with a value that may or may not be ready yet. */
function when<T>(v: T | Promise<T>, then: (v: T) => void, fail: () => void = () => {}) {
  if (v instanceof Promise) v.then(then, fail);
  else then(v);
}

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
    '2p-v2',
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
  | { s: 'offering'; peer: string; until: number }
  /** `pub`: the opponent's public key. `opening`: a room code from them is being unlocked. */
  | { s: 'accepted'; peer: string; until: number; pub: string; opening?: boolean }
  /** Setting up the actual game; the owner calls resume() if that fails. `box`: the locked room code, once made. */
  | { s: 'hosting'; peer: string; pub: string; box?: string }
  | { s: 'joining'; peer: string };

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
    private lock: CodeLock = PLAIN,
  ) {}

  private seek(now: number) {
    this.lastSeek = now;
    this.out({ k: 'seek', f: this.self });
  }

  private tell(k: 'offer' | 'accept' | 'cancel', to: string) {
    this.out(k === 'cancel' ? { k, f: this.self, to } : { k, f: this.self, to, pub: this.lock.pub });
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
    else if (st.s === 'hosting' && st.box) this.out({ k: 'room', f: this.self, to: st.peer, code: st.box });
    if (this.state.s !== 'seeking') return;
    for (const [id, at] of this.seen) if (now - at >= STALE_MS) this.seen.delete(id);
    if (now - this.lastSeek >= SEEK_MS) this.seek(now);
    this.tryOffer(now);
  }

  receive(f: MatchFrame, now = Date.now()) {
    if (f.f === this.self || ('to' in f && f.to !== this.self)) return;
    const st = this.state;
    const isPeer = 'peer' in st && st.peer === f.f;
    const pub = (f.k === 'offer' || f.k === 'accept') && typeof f.pub === 'string' && f.pub.length <= MAX_PUB ? f.pub : '';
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
          this.state = { s: 'accepted', peer: f.f, until: now + ROOM_MS, pub };
          this.tell('accept', f.f);
        } else if (isPeer && st.s === 'accepted') {
          // The key that came first is the one that counts: answering a second one would give two different secrets.
          if (pub === st.pub) this.tell('accept', f.f);
        } else if (!isPeer) this.tell('cancel', f.f);
        break;
      case 'accept':
        if (isPeer && st.s === 'offering') {
          this.state = { s: 'hosting', peer: f.f, pub };
          this.events.onHost();
        } else if (!isPeer) this.tell('cancel', f.f);
        break;
      case 'room':
        if (isPeer && st.s === 'accepted' && !st.opening && typeof f.code === 'string' && f.code.length <= MAX_BOX) {
          st.opening = true;
          const done = (code: string | null) => {
            if (this.state !== st) return;
            st.opening = false;
            // One that will not open was not locked by the opponent: wait for the real one.
            if (code === null) return;
            this.state = { s: 'joining', peer: f.f };
            this.events.onJoin(code);
          };
          when(this.lock.open(f.code, st.pub), done, () => done(null));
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
    const st = this.state;
    if (st.s !== 'hosting') return;
    when(this.lock.seal(code, st.pub), (box) => {
      if (this.state !== st) return;
      st.box = box;
      this.out({ k: 'room', f: this.self, to: st.peer, code: box });
    });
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

const ECDH = { name: 'ECDH', namedCurve: 'P-256' };
const INFO = new TextEncoder().encode('chaos-chess-match-1');
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** A fresh pair of keys for one search, and the lock they make with any one opponent's public key. */
export async function codeLock(): Promise<CodeLock> {
  const pair = (await crypto.subtle.generateKey(ECDH, false, ['deriveBits'])) as CryptoKeyPair;
  const pub = b64(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)));
  const shared = async (theirPub: string, use: 'encrypt' | 'decrypt') => {
    const theirs = await crypto.subtle.importKey('raw', unb64(theirPub), ECDH, false, []);
    const bits = await crypto.subtle.deriveBits({ name: 'ECDH', public: theirs }, pair.privateKey, 256);
    const base = await crypto.subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: INFO }, base, { name: 'AES-GCM', length: 256 }, false, [use]);
  };
  return {
    pub,
    seal: async (code, theirPub) => {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const box = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await shared(theirPub, 'encrypt'), new TextEncoder().encode(code));
      return `${b64(iv)}.${b64(new Uint8Array(box))}`;
    },
    open: async (box, theirPub) => {
      try {
        const [iv, locked] = box.split('.');
        const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, await shared(theirPub, 'decrypt'), unb64(locked));
        return new TextDecoder().decode(plain);
      } catch {
        return null;
      }
    },
  };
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
    const [keys, lock] = await Promise.all([deriveKeys(`match:${key}`), codeLock()]);
    let lobby: Lobby | null = null;
    const channel = new Channel<MatchFrame & { id: string }>(
      keys,
      LOBBY,
      (f) => lobby?.receive(f),
      () => lobby?.pairing.tick(),
    );
    lobby = new Lobby(channel, (out) => new Pairing(randomId(), out, events, lock));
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
