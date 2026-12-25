/**
 * The private side of voice over the relay: who may listen, and who can
 * actually hear whom.
 *
 * Sound sent through the relay is locked with a key of the speaker's own. The
 * speaker hands that key to each listener separately, wrapped with a secret the
 * two of them agree on (their public keys travel with the call's set-up
 * messages). So knowing the room code is not enough to listen in. When somebody
 * leaves the call the speaker switches to a new key, and somebody who joins
 * later gets a key that nothing earlier was locked with.
 *
 * Every couple of seconds each player also says, through the relay, whom they
 * can hear. A pair counts as connected once each hears the other.
 */
type Bytes = Uint8Array<ArrayBuffer>;

/** Set-up messages, carried by the game connection. */
export type RelayMsg =
  /** My public key, for agreeing on a secret with you. */
  | { k: 'rk'; pub: string }
  /** A key my sound is locked with, wrapped so that only you can open it. */
  | { k: 'rs'; id: number; iv: string; box: string };

const SOUND = 1;
const PRESENCE = 2;
/** Packet: kind, key number, 4-byte count (all three also authenticated), 12-byte nonce, locked body. */
const HEAD = 6;
const NONCE = 12;
const TAG = 16;
const MAX_PACKET = 4096;

/** Someone not heard from for this long cannot be reached this way. */
const HEARD_MS = 7000;
/** How often to say who we hear: quicker while still finding each other. */
const FAST_MS = 1000;
const SLOW_MS = 2500;
const SOONEST_MS = 250;
/** A new key is used only after the listeners have had time to receive it. */
const SWITCH_MS = 1500;
/** Keys kept per speaker, so sound locked just before a switch still opens. */
const MAX_KEYS = 4;
/** Packets taken from one speaker each second; more than that is not speech. */
const MAX_PER_SECOND = 60;
/** Packets in one speaker's name being opened at once. Anyone can send junk in that name; this bounds the work it costs. */
const MAX_OPENING = 64;
const WINDOW = 32;
const MAX_OFFERS = 4;

const ECDH = { name: 'ECDH', namedCurve: 'P-256' };
const INFO = new TextEncoder().encode('chaos-chess-voice-1');

const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const unb64 = (s: string): Bytes => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

interface OwnKey {
  id: number;
  raw: Bytes;
  key: CryptoKey;
  /** Whether anybody has been given it. */
  shared: boolean;
}

/** A speaker's key, and which of their packets have already been taken. */
interface TheirKey {
  key: CryptoKey;
  top: number;
  seen: number;
}

/** True unless this packet has been taken before (each arrives once per broker). */
const isNew = (k: TheirKey, n: number) => n > k.top || (k.top - n < WINDOW && !(k.seen & (1 << (k.top - n))));

function take(k: TheirKey, n: number) {
  if (n > k.top) {
    const by = n - k.top;
    k.seen = by >= WINDOW ? 1 : (k.seen << by) | 1;
    k.top = n;
  } else k.seen |= 1 << (k.top - n);
}

async function ownKey(id: number): Promise<OwnKey> {
  const raw = crypto.getRandomValues(new Uint8Array(32));
  return { id, raw, key: await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt']), shared: false };
}

interface Peer {
  id: number;
  send: (m: RelayMsg) => void;
  onUp: (up: boolean) => void;
  /** Set-up messages are handled one at a time, in order. */
  queue: Promise<unknown>;
  /** How many public keys they have offered; only the first good one is used. */
  offers: number;
  wrap: CryptoKey | null;
  keys: Map<number, TheirKey>;
  /** When a packet of theirs last opened. */
  heard: number;
  /** When they last said whom they hear, and whether that included us. */
  said: number;
  hearsMe: boolean;
  up: boolean;
  allowance: number;
  allowanceAt: number;
  opening: number;
  /** The number of the key that opened their latest packet; -1 before the first. */
  using: number;
  closed: boolean;
}

export interface RelaySessionPeer {
  receive(m: RelayMsg): void;
  close(): void;
}

export class RelaySession {
  private pair = crypto.subtle.generateKey(ECDH, false, ['deriveBits']) as Promise<CryptoKeyPair>;
  private pub = this.pair.then(async (p) => b64(new Uint8Array(await crypto.subtle.exportKey('raw', p.publicKey))));
  private current: OwnKey | null = null;
  private next: OwnKey | null = null;
  private switchAt = 0;
  private count = 0;
  private peers = new Map<number, Peer>();
  /** Everything that is sent or re-keyed goes through here, in order. */
  private work: Promise<unknown>;
  private lastSaid = -Infinity;
  private sayNow = false;
  private closed = false;

  /**
   * `me`: this player's number in the call (0 to 7). `publish` puts a packet on
   * this player's own relay topic. `onSound` gets each stretch of sound once.
   */
  constructor(
    private me: number,
    private publish: (packet: Uint8Array) => void,
    private onSound: (from: number, ts: number, block: Uint8Array) => void,
    /** Milliseconds that only ever go forward: the time of day can be set back. */
    private clock: () => number = () => performance.now(),
  ) {
    this.work = ownKey(0).then((k) => (this.current = k));
    // A browser that cannot make keys simply never connects this way.
    this.pub.catch(() => {});
    this.work.catch(() => {});
  }

  /** Start sharing keys with another player in the call. `send` reaches only them. */
  peer(id: number, send: (m: RelayMsg) => void, onUp: (up: boolean) => void): RelaySessionPeer {
    const old = this.peers.get(id);
    if (old) this.drop(old);
    const p: Peer = {
      id, send, onUp, queue: Promise.resolve(), offers: 0, wrap: null, keys: new Map(),
      heard: -Infinity, said: -Infinity, hearsMe: false, up: false, allowance: MAX_PER_SECOND, allowanceAt: -Infinity, opening: 0, using: -1, closed: false,
    };
    this.peers.set(id, p);
    p.queue = this.pub.then((pub) => p.closed || this.closed || send({ k: 'rk', pub })).catch(() => {});
    return {
      receive: (m) => void (p.queue = p.queue.then(() => this.setUp(p, m)).catch(() => {})),
      close: () => this.drop(p),
    };
  }

  /** A packet from another player's relay topic. */
  receive(from: number, data: Uint8Array) {
    const p = this.peers.get(from);
    if (!p || this.closed || data.length < HEAD + NONCE + TAG || data.length > MAX_PACKET) return;
    const k = p.keys.get(data[1]);
    const n = ((data[2] << 24) | (data[3] << 16) | (data[4] << 8) | data[5]) >>> 0;
    if (!k || !isNew(k, n) || p.opening >= MAX_OPENING) return;
    const kind = data[0];
    p.opening++;
    crypto.subtle
      .decrypt({ name: 'AES-GCM', iv: data.slice(HEAD, HEAD + NONCE), additionalData: data.slice(0, HEAD) }, k.key, data.slice(HEAD + NONCE))
      .then((plain) => {
        if (p.closed || this.closed || !isNew(k, n)) return;
        const at = this.clock();
        // Only packets that really are theirs count against what one speaker may send.
        if (at - p.allowanceAt >= 1000) {
          p.allowanceAt = at;
          p.allowance = MAX_PER_SECOND;
        }
        if (p.allowance-- <= 0) return;
        take(k, n);
        p.using = data[1];
        // Answer a first hello at once, so the two find each other quickly.
        if (at - p.heard >= HEARD_MS) this.sayNow = true;
        p.heard = at;
        const body = new Uint8Array(plain);
        if (kind === PRESENCE && body.length >= 1) {
          p.said = at;
          p.hearsMe = !!(body[0] & (1 << this.me));
        } else if (kind === SOUND && body.length > 4) {
          this.onSound(from, new DataView(plain).getUint32(0), body.subarray(4));
        }
        this.judge(p, at);
        // Answer from here too: page timers slow to a crawl in a tab that is not on screen.
        this.tick(at);
      })
      .catch(() => {
        /* not locked with this key: not for us */
      })
      .finally(() => p.opening--);
  }

  /** Send a stretch of our own sound. `ts`: where it starts on our sample clock. */
  sendSound(ts: number, block: Uint8Array) {
    const body = new Uint8Array(4 + block.length);
    new DataView(body.buffer).setUint32(0, ts >>> 0);
    body.set(block, 4);
    this.post(SOUND, body);
  }

  /** Say who we hear straight away: the relay has just become reachable. */
  hello() {
    this.lastSaid = -Infinity;
    this.tick();
  }

  /** Call a few times a second. */
  tick(now = this.clock()) {
    if (this.closed) return;
    if (this.next && now >= this.switchAt) {
      this.current = this.next;
      this.next = null;
      // Whoever has only this key has heard nothing from us yet.
      this.sayNow = true;
    }
    let searching = false;
    for (const p of this.peers.values()) {
      this.judge(p, now);
      if (!p.up) searching = true;
    }
    const since = now - this.lastSaid;
    if (this.peers.size && (since >= (searching ? FAST_MS : SLOW_MS) || (this.sayNow && since >= SOONEST_MS))) {
      this.lastSaid = now;
      this.sayNow = false;
      let hear = 0;
      for (const p of this.peers.values()) if (now - p.heard < HEARD_MS) hear |= 1 << p.id;
      this.post(PRESENCE, new Uint8Array([hear]));
    }
  }

  close() {
    this.closed = true;
    for (const p of this.peers.values()) p.closed = true;
    this.peers.clear();
  }

  private judge(p: Peer, now: number) {
    const up = !p.closed && p.hearsMe && now - p.heard < HEARD_MS && now - p.said < HEARD_MS;
    if (up === p.up) return;
    p.up = up;
    p.onUp(up);
  }

  private post(kind: number, body: Bytes) {
    this.work = this.work
      .then(async () => {
        const k = this.current;
        if (!k || this.closed) return;
        const n = (this.count = (this.count + 1) >>> 0);
        const head = new Uint8Array([kind, k.id, n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
        const iv = crypto.getRandomValues(new Uint8Array(NONCE));
        const locked = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: head }, k.key, body));
        if (this.closed) return;
        const packet = new Uint8Array(HEAD + NONCE + locked.length);
        packet.set(head);
        packet.set(iv, HEAD);
        packet.set(locked, HEAD + NONCE);
        this.publish(packet);
      })
      .catch(() => {});
  }

  private async setUp(p: Peer, m: RelayMsg) {
    if (p.closed || this.closed || typeof m !== 'object' || m === null) return;
    if (m.k === 'rk') {
      if (p.wrap || p.offers >= MAX_OFFERS || typeof m.pub !== 'string' || m.pub.length > 200) return;
      p.offers++;
      const theirs = await crypto.subtle.importKey('raw', unb64(m.pub), ECDH, false, []);
      const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: theirs }, (await this.pair).privateKey, 256);
      const base = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
      p.wrap = await crypto.subtle.deriveKey(
        { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: INFO },
        base,
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt'],
      );
      await this.work;
      // A newcomer must not be able to open what was said before they came. A key
      // that is waiting to come into use has locked nothing yet; so has one that
      // nobody else holds. Otherwise everyone moves to a new key.
      if (this.next) await this.give(p, this.next);
      else if (this.current && !this.current.shared) await this.give(p, this.current);
      else this.rekey();
      this.sayNow = true;
    } else if (m.k === 'rs') {
      if (!p.wrap || !Number.isInteger(m.id) || m.id < 0 || m.id > 255) return;
      if (typeof m.iv !== 'string' || typeof m.box !== 'string' || m.iv.length > 40 || m.box.length > 200) return;
      const raw = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(m.iv), additionalData: new Uint8Array([m.id]) }, p.wrap, unb64(m.box));
      if (raw.byteLength !== 32) return;
      const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
      p.keys.delete(m.id);
      p.keys.set(m.id, { key, top: 0, seen: 0 });
      // Make room, but never by dropping the key they are speaking with right now:
      // they go on using it until a moment after their last change of key.
      for (const old of [...p.keys.keys()]) {
        if (p.keys.size <= MAX_KEYS) break;
        if (old !== p.using) p.keys.delete(old);
      }
    }
  }

  private async give(p: Peer, k: OwnKey) {
    if (!p.wrap || p.closed || this.closed) return;
    const iv = crypto.getRandomValues(new Uint8Array(NONCE));
    const box = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new Uint8Array([k.id]) }, p.wrap, k.raw);
    if (p.closed || this.closed) return;
    k.shared = true;
    p.send({ k: 'rs', id: k.id, iv: b64(iv), box: b64(new Uint8Array(box)) });
  }

  /** Make a new key, hand it to everyone in the call, and start using it once they have had time to receive it. */
  private rekey() {
    this.work = this.work
      .then(async () => {
        const k = await ownKey((((this.next ?? this.current)?.id ?? 0) + 1) & 255);
        if (this.closed) return;
        this.next = k;
        this.switchAt = this.clock() + SWITCH_MS;
        for (const other of this.peers.values()) await this.give(other, k);
      })
      .catch(() => {});
  }

  private drop(p: Peer) {
    if (p.closed) return;
    p.closed = true;
    if (this.peers.get(p.id) === p) this.peers.delete(p.id);
    if (this.closed) return;
    // Whoever left has our key: change it, so they cannot go on listening.
    this.rekey();
  }
}
