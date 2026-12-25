/**
 * Fallback transport for players whose browsers cannot reach each other
 * directly (mobile data, strict routers, office networks). Messages travel
 * through public MQTT-over-WebSocket brokers, encrypted with a key derived from
 * the room code, so the brokers cannot read them.
 *
 * Every frame goes to all connected brokers and duplicates are dropped by
 * sequence number, so one broker failing does not interrupt a game.
 *
 * The default is a free public test server, with no promise that it stays up.
 * A game with many players should bring its own: set VITE_RELAY_URLS.
 */
const DEFAULT_BROKERS = ['wss://broker.emqx.io:8084/mqtt'];
const env = import.meta.env;
const BROKERS: string[] = env.VITE_RELAY_URLS
  ? String(env.VITE_RELAY_URLS).split(',').map((s) => s.trim()).filter(Boolean)
  : DEFAULT_BROKERS;

const TICK_MS = 1000;
const RESEND_MS = 3000;
const HEARTBEAT_MS = 15000;
/** Background tabs may only run timers once a minute, so be patient. */
const GONE_MS = 90000;
const MAX_PACKET = 1 << 20;
/** Sound is only worth sending while a broker keeps up: past this backlog, drop it. */
const CONGESTED_BYTES = 32000;
/** How far ahead of the next expected message a link will buffer. */
const WINDOW = 256;
/** A room never needs more connections than this, even counting people who are turned away. */
const MAX_LINKS = 32;

const enc = new TextEncoder();
const dec = new TextDecoder();

/** Encryption needs a secure page (https or localhost). */
export const relaySupported = () => BROKERS.length > 0 && typeof WebSocket !== 'undefined' && !!globalThis.crypto?.subtle;

/* ------------------------------------------------------------------ */
/* Minimal MQTT 3.1.1 client (QoS 0)                                   */
/* ------------------------------------------------------------------ */

type Bytes = Uint8Array<ArrayBuffer>;

function concat(...parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const mqttString = (s: string) => {
  const b = enc.encode(s);
  return concat(new Uint8Array([b.length >> 8, b.length & 255]), b);
};

export function mqttPacket(head: number, ...body: Uint8Array[]): Bytes {
  const payload = concat(...body);
  const len: number[] = [];
  let n = payload.length;
  do {
    const byte = n % 128;
    n = Math.floor(n / 128);
    len.push(n ? byte | 128 : byte);
  } while (n);
  return concat(new Uint8Array([head, ...len]), payload);
}

/** Split off complete packets; a WebSocket message may hold part of one, or several. */
export function parsePackets(buf: Uint8Array): { packets: { head: number; body: Uint8Array }[]; rest: Uint8Array } {
  const packets: { head: number; body: Uint8Array }[] = [];
  let at = 0;
  while (at + 1 < buf.length) {
    let len = 0;
    let shift = 1;
    let i = at + 1;
    let complete = false;
    while (i < buf.length && i < at + 5) {
      const b = buf[i++];
      len += (b & 127) * shift;
      shift *= 128;
      if (!(b & 128)) {
        complete = true;
        break;
      }
    }
    if (!complete || i + len > buf.length) break;
    packets.push({ head: buf[at], body: buf.slice(i, i + len) });
    at = i + len;
  }
  return { packets, rest: buf.slice(at) };
}

class Broker {
  ready = false;
  private ws: WebSocket | null = null;
  private buf: Uint8Array = new Uint8Array(0);
  private closed = false;
  private failures = 0;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private ping: ReturnType<typeof setInterval> | undefined;
  private lastHeard = 0;

  constructor(
    private url: string,
    private topics: string[],
    private onPayload: (data: Uint8Array, topic: string) => void,
    private onReady: () => void,
  ) {
    this.connect();
  }

  private connect() {
    if (this.closed) return;
    clearTimeout(this.retry);
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.url, 'mqtt');
    } catch {
      return; // malformed URL: this broker can never work
    }
    this.ws = ws;
    this.buf = new Uint8Array(0);
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => {
      const id = 'cc' + randomId().slice(0, 18);
      // Clean session, 120 s keep-alive.
      ws.send(mqttPacket(0x10, mqttString('MQTT'), new Uint8Array([4, 2, 0, 120]), mqttString(id)));
    };
    ws.onmessage = (e) => {
      if (ws !== this.ws) return;
      this.lastHeard = Date.now();
      const { packets, rest } = parsePackets(concat(this.buf, new Uint8Array(e.data as ArrayBuffer)));
      // No real packet is this large; a server sending one is broken or hostile.
      if (rest.length > MAX_PACKET) return this.lost();
      this.buf = rest;
      for (const p of packets) this.onPacket(ws, p.head, p.body);
    };
    ws.onclose = () => {
      if (ws === this.ws) this.lost();
    };
    // Give up on connections that never complete.
    this.retry = setTimeout(() => {
      if (ws === this.ws && !this.ready) this.lost();
    }, 10000);
  }

  private onPacket(ws: WebSocket, head: number, body: Uint8Array) {
    const type = head >> 4;
    if (type === 2) {
      if (body[1] !== 0) return this.lost();
      ws.send(mqttPacket(0x82, new Uint8Array([0, 1]), ...this.topics.flatMap((t) => [mqttString(t), new Uint8Array([0])])));
    } else if (type === 9) {
      if (body.subarray(2).includes(0x80)) return this.lost();
      clearTimeout(this.retry);
      this.ready = true;
      this.failures = 0;
      clearInterval(this.ping);
      this.ping = setInterval(() => {
        if (Date.now() - this.lastHeard > 100000) this.lost();
        else if (ws.readyState === WebSocket.OPEN) ws.send(mqttPacket(0xc0));
      }, 30000);
      this.onReady();
    } else if (type === 3) {
      const topicLen = (body[0] << 8) | body[1];
      this.onPayload(body.slice(2 + topicLen + ((head & 6) ? 2 : 0)), dec.decode(body.subarray(2, 2 + topicLen)));
    }
  }

  private lost() {
    const ws = this.ws;
    this.ws = null;
    this.ready = false;
    clearInterval(this.ping);
    clearTimeout(this.retry);
    ws?.close();
    if (!this.closed) this.retry = setTimeout(() => this.connect(), Math.min(15000, 500 * 2 ** this.failures++));
  }

  /** `droppable`: skip it rather than queue it behind a backlog. */
  publish(topic: string, data: Uint8Array, droppable = false) {
    if (!this.ready || this.ws?.readyState !== WebSocket.OPEN) return;
    if (droppable && this.ws.bufferedAmount > CONGESTED_BYTES) return;
    this.ws.send(mqttPacket(0x30, mqttString(topic), data));
  }

  close() {
    this.closed = true;
    this.lost();
  }
}

/* ------------------------------------------------------------------ */
/* Encryption                                                          */
/* ------------------------------------------------------------------ */

export const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');

export interface RoomKeys {
  key: CryptoKey;
  /**
   * Public topic name. The code cannot be read off it, but both come from the
   * code alone, so someone who tries every code can find the one that gives this
   * name. A six-letter code has about a thousand million possibilities: enough
   * against the curious, not against someone set on it with fast hardware.
   * Matchmaking rooms use a code far too long for that (room.ts).
   */
  topic: string;
}

const derived = new Map<string, Promise<RoomKeys>>();

/** Worked out once per code: it is slow on purpose, and a room and its voice call both need it. */
export function deriveKeys(code: string): Promise<RoomKeys> {
  let keys = derived.get(code);
  if (!keys) {
    if (derived.size >= 8) derived.clear();
    derived.set(code, (keys = stretch(code)));
    keys.catch(() => derived.delete(code));
  }
  return keys;
}

async function stretch(code: string): Promise<RoomKeys> {
  const base = await crypto.subtle.importKey('raw', enc.encode(code), 'PBKDF2', false, ['deriveBits']);
  const bits = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode('chaos-chess-relay-v1'), iterations: 200000 },
      base,
      512,
    ),
  );
  const key = await crypto.subtle.importKey('raw', bits.slice(0, 32), 'AES-GCM', false, ['encrypt', 'decrypt']);
  const topic = Array.from(bits.slice(32, 48), (b) => b.toString(16).padStart(2, '0')).join('');
  return { key, topic: `chaoschess/${topic}` };
}

export async function seal(key: CryptoKey, value: unknown): Promise<Uint8Array> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(value)));
  return concat(iv, new Uint8Array(ct));
}

export async function unseal(key: CryptoKey, data: Uint8Array): Promise<unknown> {
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: data.slice(0, 12) }, key, data.slice(12));
  return JSON.parse(dec.decode(pt));
}

/* ------------------------------------------------------------------ */
/* Reliable, ordered link between two players                          */
/* ------------------------------------------------------------------ */

export type Frame =
  | { k: 'syn' | 'open' | 'hb' | 'bye'; f: string }
  | { k: 'ack'; f: string; n: number }
  | { k: 'dat'; f: string; n: number; d: unknown };

export class RelayLink {
  onData: (d: unknown) => void = () => {};
  onClose: () => void = () => {};
  open = true;
  private nextOut = 1;
  private nextIn = 1;
  private unacked = new Map<number, { d: unknown; at: number }>();
  private early = new Map<number, unknown>();
  private lastSeen = Date.now();
  private lastSent = Date.now();
  private lastTick = Date.now();

  constructor(
    readonly id: string,
    private self: string,
    private out: (f: Frame) => void,
  ) {}

  private emit(f: Frame) {
    this.lastSent = Date.now();
    this.out(f);
  }

  send(d: unknown) {
    if (!this.open) return;
    const n = this.nextOut++;
    this.unacked.set(n, { d, at: Date.now() });
    this.emit({ k: 'dat', f: this.self, n, d });
  }

  receive(f: Frame) {
    if (!this.open) return;
    this.lastSeen = Date.now();
    if (f.k === 'bye') this.end();
    else if (f.k === 'ack') {
      if (!Number.isInteger(f.n)) return;
      for (const n of this.unacked.keys()) if (n <= f.n) this.unacked.delete(n);
    } else if (f.k === 'dat') {
      if (!Number.isInteger(f.n) || f.n >= this.nextIn + WINDOW) return;
      if (f.n >= this.nextIn) this.early.set(f.n, f.d);
      const ready: unknown[] = [];
      while (this.early.has(this.nextIn)) {
        ready.push(this.early.get(this.nextIn));
        this.early.delete(this.nextIn++);
      }
      this.emit({ k: 'ack', f: this.self, n: this.nextIn - 1 });
      for (const d of ready) this.onData(d);
    }
  }

  tick(now = Date.now()) {
    if (!this.open) return;
    // This device was asleep: give the other side a chance to be heard again.
    if (now - this.lastTick > GONE_MS / 2) this.lastSeen = Math.max(this.lastSeen, now - GONE_MS / 2);
    this.lastTick = now;
    if (now - this.lastSeen > GONE_MS) return this.end();
    for (const [n, m] of this.unacked) {
      if (now - m.at < RESEND_MS) continue;
      m.at = now;
      this.emit({ k: 'dat', f: this.self, n, d: m.d });
    }
    if (now - this.lastSent > HEARTBEAT_MS) this.emit({ k: 'hb', f: this.self });
  }

  private end() {
    if (!this.open) return;
    this.open = false;
    this.onClose();
  }

  close() {
    if (!this.open) return;
    this.open = false;
    this.emit({ k: 'bye', f: this.self });
  }
}

/** Sends and receives encrypted frames on one topic, over every broker. */
export class Channel<F extends { f: string } = Frame> {
  private brokers: Broker[];
  private outQueue: Promise<void> = Promise.resolve();
  private inQueue: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(
    private keys: RoomKeys,
    inbox: string,
    onFrame: (f: F) => void,
    onReady: () => void,
  ) {
    const receive = (data: Uint8Array) => {
      this.inQueue = this.inQueue
        .then(async () => {
          const f = (await unseal(keys.key, data)) as F;
          if (!this.closed && typeof f?.f === 'string') onFrame(f);
        })
        .catch(() => {
          /* not from this room */
        });
    };
    this.brokers = BROKERS.map((url) => new Broker(url, [`${keys.topic}/${inbox}`], receive, onReady));
  }

  get ready() {
    return this.brokers.some((b) => b.ready);
  }

  send(to: string, f: F) {
    this.outQueue = this.outQueue
      .then(async () => this.sendNow(to, await seal(this.keys.key, f)))
      .catch(() => {});
  }

  /** Already-encrypted data goes out synchronously, which matters while a tab is closing. */
  sendNow(to: string, sealed: Uint8Array) {
    for (const b of this.brokers) b.publish(`${this.keys.topic}/${to}`, sealed);
  }

  close() {
    this.closed = true;
    // Let queued goodbyes leave first.
    void this.outQueue.then(() => this.brokers.forEach((b) => b.close()));
  }
}

/**
 * Loose packets on a few topics, over every broker: no receipts, no resending,
 * no order. For sound, where late is worse than lost. Not encrypted here.
 */
export class Datagrams {
  private brokers: Broker[];

  /** `onReady`: a broker has (re)connected, so packets can get through. */
  constructor(listen: string[], onData: (topic: string, data: Uint8Array) => void, onReady: () => void) {
    this.brokers = BROKERS.map((url) => new Broker(url, listen, (d, t) => onData(t, d), onReady));
  }

  send(topic: string, data: Uint8Array) {
    for (const b of this.brokers) b.publish(topic, data, true);
  }

  close() {
    this.brokers.forEach((b) => b.close());
  }
}

const HOST = 'host';

export class RelayHost {
  private links = new Map<string, RelayLink>();
  private byes = new Map<string, Uint8Array>();
  private channel: Channel;
  private timer: ReturnType<typeof setInterval>;

  private constructor(keys: RoomKeys, onLink: (l: RelayLink) => void, onReady: () => void) {
    this.channel = new Channel(
      keys,
      HOST,
      (f) => {
        let link = this.links.get(f.f);
        if (f.k === 'syn') {
          if (!link) {
            if (this.links.size >= MAX_LINKS) {
              for (const [id, l] of this.links) {
                if (!l.open) {
                  this.links.delete(id);
                  this.byes.delete(id);
                }
              }
              if (this.links.size >= MAX_LINKS) return;
            }
            link = new RelayLink(f.f, HOST, (out) => this.channel.send(f.f, out));
            this.links.set(f.f, link);
            void seal(keys.key, { k: 'bye', f: HOST } satisfies Frame).then((b) => this.byes.set(f.f, b));
            onLink(link);
          }
          this.channel.send(f.f, link.open ? { k: 'open', f: HOST } : { k: 'bye', f: HOST });
        } else if (link?.open) link.receive(f);
        else if (f.k !== 'bye' && f.k !== 'ack') this.channel.send(f.f, { k: 'bye', f: HOST });
      },
      onReady,
    );
    this.timer = setInterval(() => this.links.forEach((l) => l.tick()), TICK_MS);
    addEventListener('pagehide', this.bye);
  }

  static async open(code: string, onLink: (l: RelayLink) => void, onReady: () => void): Promise<RelayHost> {
    return new RelayHost(await deriveKeys(code), onLink, onReady);
  }

  private bye = () => {
    for (const [id, b] of this.byes) if (this.links.get(id)?.open) this.channel.sendNow(id, b);
  };

  close() {
    removeEventListener('pagehide', this.bye);
    clearInterval(this.timer);
    this.links.forEach((l) => l.close());
    this.channel.close();
  }
}

export class RelayGuest {
  private channel: Channel;
  private timer: ReturnType<typeof setInterval>;
  private link: RelayLink | null = null;
  private byeSealed: Uint8Array | null = null;
  private self = randomId();
  /** When a broker first became reachable, or 0. */
  readyAt = 0;

  private constructor(keys: RoomKeys, onLink: (l: RelayLink) => void) {
    const syn = () => this.channel.send(HOST, { k: 'syn', f: this.self });
    this.channel = new Channel(
      keys,
      this.self,
      (f) => {
        if (f.k === 'open' && !this.link) {
          this.link = new RelayLink(HOST, this.self, (out) => this.channel.send(HOST, out));
          onLink(this.link);
        } else this.link?.receive(f);
      },
      () => {
        this.readyAt ||= Date.now();
        if (!this.link) syn();
      },
    );
    void seal(keys.key, { k: 'bye', f: this.self } satisfies Frame).then((b) => (this.byeSealed = b));
    this.timer = setInterval(() => {
      if (this.link) this.link.tick();
      else if (this.channel.ready) syn();
    }, TICK_MS);
    addEventListener('pagehide', this.bye);
  }

  static async open(code: string, onLink: (l: RelayLink) => void): Promise<RelayGuest> {
    return new RelayGuest(await deriveKeys(code), onLink);
  }

  private bye = () => {
    if (this.link?.open && this.byeSealed) this.channel.sendNow(HOST, this.byeSealed);
  };

  close() {
    removeEventListener('pagehide', this.bye);
    clearInterval(this.timer);
    if (this.link) this.link.close();
    else this.channel.send(HOST, { k: 'bye', f: this.self });
    this.channel.close();
  }
}
