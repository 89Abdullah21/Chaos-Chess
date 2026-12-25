import Peer, { type DataConnection, type PeerOptions } from 'peerjs';
import { ICE } from './ice';
import { RelayGuest, RelayHost, relaySupported, type RelayLink } from './relay';

/**
 * Rooms prefer direct browser-to-browser (WebRTC) connections. The free PeerJS
 * broker only introduces the players; game data flows between their browsers.
 * When a direct connection is impossible, an encrypted relay takes over (relay.ts).
 * The room code is the host's public peer id (with a prefix), so a friend who
 * types the code connects straight to the host.
 */
const PREFIX = 'chaoschess-v2-';
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O or 1/I
export const CODE_LENGTH = 6;
/**
 * For rooms arranged by matchmaking. Nobody has to type this code, so it is long
 * enough that it cannot be found by trying them all. A code short enough to
 * read out to a friend can be: see the note on room keys in relay.ts.
 */
export const MATCH_CODE_LENGTH = 26;

/** Codes come from the secure random source: the code is also the room's encryption secret. */
export const makeCode = (length = CODE_LENGTH) =>
  Array.from(crypto.getRandomValues(new Uint8Array(length)), (b) => ALPHABET[b % ALPHABET.length]).join('');

export const normalizeCode = (s: string, length = CODE_LENGTH) =>
  s
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, length);

/** Read the code out of whatever was pasted: the code, the invite link or a message containing either. */
export function parseCodeInput(s: string): string {
  const found =
    /[?&]join=([a-z0-9]{6})(?![a-z0-9])/i.exec(s) ?? /(?<![A-Za-z0-9])([A-HJ-NP-Z2-9]{6})(?![A-Za-z0-9])/.exec(s);
  return normalizeCode(found ? found[1] : s);
}

/**
 * Matchmaking server. Defaults to the free public PeerJS cloud server; set
 * VITE_PEER_HOST (and optionally VITE_PEER_PORT / VITE_PEER_PATH / VITE_PEER_SECURE)
 * at build time to use your own PeerJS server instead.
 */
const env = import.meta.env;
const SERVER: PeerOptions = env.VITE_PEER_HOST
  ? {
      config: ICE,
      host: env.VITE_PEER_HOST,
      port: env.VITE_PEER_PORT ? Number(env.VITE_PEER_PORT) : undefined,
      path: env.VITE_PEER_PATH || '/',
      secure: env.VITE_PEER_SECURE ? env.VITE_PEER_SECURE === 'true' : location.protocol === 'https:',
    }
  : { config: ICE };

/** Errors from a flaky connection to the matchmaking server — worth another try. */
const RETRYABLE = new Set(['network', 'server-error', 'socket-error', 'socket-closed']);

const NO_ROOM = "Room doesn't exist. Check the code, and make sure the host still has the game open.";
/** For when nobody could say whether the room is there: the relay is sometimes slow to pass the first messages. */
const NO_ANSWER = 'No answer from that room. Check the code, make sure the host still has the game open, and try again.';

function friendlyError(type: string | undefined): string {
  switch (type) {
    case 'peer-unavailable':
      return NO_ROOM;
    case 'network':
    case 'server-error':
    case 'socket-error':
    case 'socket-closed':
      return 'Could not reach the matchmaking server. Check your internet connection.';
    case 'browser-incompatible':
      return 'This browser does not support online play.';
    default:
      return 'Connection failed. Please try again.';
  }
}

/** One player's connection, direct or relayed. */
interface Link {
  readonly open: boolean;
  send(msg: unknown): void;
  close(): void;
}

/**
 * First message on the connection the guest settled on. A guest may briefly
 * hold both a direct and a relayed connection; only the chosen one takes a seat.
 */
const JOIN = { t: 'join' };

export class HostRoom {
  private links = new Map<string, Link>();
  private joined = new Set<string>();
  private peer: Peer | null = null;
  private relay: RelayHost | null = null;
  private closed = false;
  private failures = 0;
  private retry: ReturnType<typeof setTimeout> | undefined;
  onJoin: (id: string) => void = () => {};
  onLeave: (id: string) => void = () => {};
  onMessage: (id: string, msg: unknown) => void = () => {};

  private constructor(readonly code: string) {}

  static async open(codeLength = CODE_LENGTH): Promise<HostRoom> {
    for (let attempt = 0; attempt < 6; attempt++) {
      const room = new HostRoom(makeCode(codeLength));
      const res = await room.start();
      if (res === 'ok') return room;
      room.close();
      if (res !== 'taken') throw new Error(res);
    }
    throw new Error('Could not create a room. Please try again.');
  }

  /** Resolves once friends can reach this room by at least one route. */
  private start(): Promise<string> {
    return new Promise((resolve) => {
      let peerError = '';
      let relayReady = false;
      const deadline = setTimeout(() => resolve(relayReady ? 'ok' : peerError || friendlyError('network')), 15000);
      const done = (res: string) => {
        clearTimeout(deadline);
        resolve(res);
      };
      if (relaySupported()) {
        const ready = () => {
          relayReady = true;
          if (peerError) done('ok');
        };
        RelayHost.open(this.code, (l) => this.addRelayed(l), ready).then(
          (relay) => {
            if (this.closed) relay.close();
            else this.relay = relay;
          },
          () => {},
        );
      }
      this.connectPeer(
        () => done('ok'),
        (type) => {
          if (type === 'unavailable-id') return done('taken');
          peerError = friendlyError(type);
          if (relayReady) done('ok');
          else if (!RETRYABLE.has(type ?? '') && !relaySupported()) done(peerError);
        },
      );
      document.addEventListener('visibilitychange', this.wake);
    });
  }

  /** Stay registered with the matchmaking server, however often the connection drops. */
  private connectPeer(onOpen: () => void = () => {}, onError: (type?: string) => void = () => {}) {
    const peer = new Peer(PREFIX + this.code, SERVER);
    this.peer = peer;
    peer.on('open', () => {
      this.failures = 0;
      onOpen();
    });
    peer.on('error', (e: { type?: string }) => onError(e.type));
    peer.on('connection', (conn) => this.addDirect(conn));
    const again = () => {
      if (this.closed || this.peer !== peer) return;
      clearTimeout(this.retry);
      this.retry = setTimeout(() => this.reconnect(onOpen, onError), Math.min(10000, 500 * 2 ** this.failures++));
    };
    peer.on('disconnected', again);
    peer.on('close', again);
  }

  private reconnect(onOpen?: () => void, onError?: (type?: string) => void) {
    clearTimeout(this.retry);
    if (this.closed || !this.peer) return;
    if (this.peer.destroyed) this.connectPeer(onOpen, onError);
    else if (this.peer.disconnected) this.peer.reconnect();
  }

  /** Phones drop connections while the host is in another app sharing the code. */
  private wake = () => {
    if (document.visibilityState === 'visible') this.reconnect();
  };

  private addDirect(conn: DataConnection) {
    const id = conn.connectionId;
    conn.on('open', () => this.links.set(id, conn));
    conn.on('data', (d) => this.receive(id, d));
    conn.on('close', () => this.drop(id));
    conn.on('error', () => this.drop(id));
  }

  private addRelayed(link: RelayLink) {
    this.links.set(link.id, link);
    link.onData = (d) => this.receive(link.id, d);
    link.onClose = () => this.drop(link.id);
  }

  private receive(id: string, msg: unknown) {
    if (!this.links.has(id)) return;
    if (this.joined.has(id)) this.onMessage(id, msg);
    else if ((msg as { t?: string } | null)?.t === JOIN.t) {
      this.joined.add(id);
      this.onJoin(id);
    }
  }

  private drop(id: string) {
    this.links.delete(id);
    if (this.joined.delete(id)) this.onLeave(id);
  }

  send(id: string, msg: unknown) {
    const l = this.links.get(id);
    if (l?.open) l.send(msg);
  }

  broadcast(msg: unknown) {
    for (const id of this.joined) this.send(id, msg);
  }

  kick(id: string) {
    const l = this.links.get(id);
    this.links.delete(id);
    this.joined.delete(id);
    l?.close();
  }

  close() {
    this.closed = true;
    clearTimeout(this.retry);
    document.removeEventListener('visibilitychange', this.wake);
    for (const id of [...this.links.keys()]) this.kick(id);
    this.relay?.close();
    this.peer?.destroy();
  }
}

/** How long a direct connection may take before the relay is tried alongside it. */
const RELAY_AFTER_MS = 3000;
/** How long a reachable relay waits for the host before concluding there is no such room. */
const HOST_ANSWER_MS = 7000;
/**
 * The same wait when the matchmaking server could not be asked about the room.
 * It is longer because the public relay can take a good few seconds to start
 * passing messages to someone who has only just connected to it.
 */
const SLOW_ANSWER_MS = 18000;
const JOIN_TIMEOUT_MS = 30000;

export class GuestRoom {
  onClose: () => void = () => {};
  private handler: ((msg: unknown) => void) | null = null;
  private waiting: unknown[] = [];

  private constructor(
    private link: Link,
    private shutDown: () => void,
  ) {}

  /** Messages that arrive before anyone is listening are kept. */
  set onMessage(fn: (msg: unknown) => void) {
    this.handler = fn;
    // The handler may replace itself while handling a message.
    while (this.waiting.length) this.handler(this.waiting.shift());
  }

  private receive(msg: unknown) {
    if (this.handler) this.handler(msg);
    else this.waiting.push(msg);
  }

  /** Try a direct connection, then the relay; whichever opens first wins. */
  static join(rawCode: string, codeLength = CODE_LENGTH): Promise<GuestRoom> {
    const code = normalizeCode(rawCode, codeLength);
    return new Promise((resolve, reject) => {
      let settled = false;
      let peer: Peer | null = null;
      let relay: RelayGuest | null = null;
      let relayStarted = false;
      let directError = '';
      let attempts = 0;
      let retry: ReturnType<typeof setTimeout> | undefined;

      const stopTimers = () => {
        clearTimeout(relayTimer);
        clearTimeout(deadline);
        clearTimeout(retry);
        clearInterval(answerTimer);
      };
      const fail = (msg: string) => {
        if (settled) return;
        settled = true;
        stopTimers();
        peer?.destroy();
        relay?.close();
        reject(new Error(msg));
      };
      const win = (link: Link, shutDown: () => void): GuestRoom => {
        settled = true;
        stopTimers();
        const room = new GuestRoom(link, shutDown);
        link.send(JOIN);
        resolve(room);
        return room;
      };

      const startRelay = () => {
        if (relayStarted || settled) return;
        relayStarted = true;
        RelayGuest.open(code, (link) => {
          if (settled) return;
          peer?.destroy();
          const room = win(link, () => relay?.close());
          link.onData = (d) => room.receive(d);
          link.onClose = () => room.onClose();
        }).then(
          (r) => {
            relay = r;
            if (settled) r.close();
          },
          () => directError && fail(directError),
        );
      };

      const directFailed = (type?: string) => {
        if (settled) return;
        if (RETRYABLE.has(type ?? '') && ++attempts < 5) {
          clearTimeout(retry);
          retry = setTimeout(tryDirect, 400 + attempts * 500);
        } else directError = friendlyError(type);
        if (relaySupported()) startRelay();
        else if (directError) fail(directError);
      };

      const tryDirect = () => {
        if (settled) return;
        peer?.destroy();
        const p = new Peer(SERVER);
        peer = p;
        let failed = false;
        const failOnce = (type?: string) => {
          if (failed || peer !== p) return;
          failed = true;
          directFailed(type);
        };
        p.on('error', (e: { type?: string }) => failOnce(e.type));
        p.once('open', () => {
          const conn = p.connect(PREFIX + code, { reliable: true });
          conn.on('error', () => failOnce());
          conn.once('open', () => {
            if (settled) return;
            relay?.close();
            const room = win(conn, () => p.destroy());
            conn.on('data', (d) => room.receive(d));
            conn.on('close', () => room.onClose());
            conn.on('error', () => room.onClose());
          });
        });
      };

      const relayTimer = setTimeout(() => relaySupported() && startRelay(), RELAY_AFTER_MS);
      const deadline = setTimeout(
        () => fail(directError || 'Could not connect to the host. Ask them to keep the game open, then try again.'),
        JOIN_TIMEOUT_MS,
      );
      const answerTimer = setInterval(() => {
        // Every host also listens on the relay, so silence there means the room isn't there.
        const sure = directError === NO_ROOM;
        if (directError && relay?.readyAt && Date.now() - relay.readyAt > (sure ? HOST_ANSWER_MS : SLOW_ANSWER_MS)) fail(sure ? NO_ROOM : NO_ANSWER);
      }, 500);
      tryDirect();
    });
  }

  send(msg: unknown) {
    if (this.link.open) this.link.send(msg);
  }

  close() {
    this.link.close();
    this.shutDown();
  }
}
