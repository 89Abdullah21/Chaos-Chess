import Peer, { type DataConnection, type PeerOptions } from 'peerjs';

/**
 * Rooms are direct browser-to-browser (WebRTC) connections. The free PeerJS
 * broker only introduces the players; game data flows between their browsers.
 * The room code is the host's public peer id (with a prefix), so a friend who
 * types the code connects straight to the host.
 */
const PREFIX = 'chaoschess-v1-';
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O or 1/I
export const CODE_LENGTH = 6;

export const makeCode = () =>
  Array.from({ length: CODE_LENGTH }, () => ALPHABET[Math.floor(Math.random() * ALPHABET.length)]).join('');

export const normalizeCode = (s: string) =>
  s
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, CODE_LENGTH);

/**
 * Matchmaking server. Defaults to the free public PeerJS cloud server; set
 * VITE_PEER_HOST (and optionally VITE_PEER_PORT / VITE_PEER_PATH / VITE_PEER_SECURE)
 * at build time to use your own PeerJS server instead.
 */
const env = import.meta.env;
const SERVER: PeerOptions = env.VITE_PEER_HOST
  ? {
      host: env.VITE_PEER_HOST,
      port: env.VITE_PEER_PORT ? Number(env.VITE_PEER_PORT) : undefined,
      path: env.VITE_PEER_PATH || '/',
      secure: env.VITE_PEER_SECURE ? env.VITE_PEER_SECURE === 'true' : location.protocol === 'https:',
    }
  : {};

/** Errors from a flaky connection to the matchmaking server — worth another try. */
const RETRYABLE = new Set(['network', 'server-error', 'socket-error', 'socket-closed']);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function friendlyError(type: string | undefined): string {
  switch (type) {
    case 'peer-unavailable':
      return 'No room with that code. Check the code and make sure the host is still waiting.';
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

export class HostRoom {
  readonly conns = new Map<string, DataConnection>();
  onJoin: (id: string) => void = () => {};
  onLeave: (id: string) => void = () => {};
  onMessage: (id: string, msg: unknown) => void = () => {};
  onBroken: (reason: string) => void = () => {};

  private constructor(
    readonly code: string,
    private peer: Peer,
  ) {
    peer.on('connection', (conn) => {
      conn.on('open', () => {
        this.conns.set(conn.peer, conn);
        this.onJoin(conn.peer);
      });
      conn.on('data', (d) => this.onMessage(conn.peer, d));
      const gone = () => {
        if (this.conns.delete(conn.peer)) this.onLeave(conn.peer);
      };
      conn.on('close', gone);
      conn.on('error', gone);
    });
    peer.on('disconnected', () => {
      // Lost the broker: existing games keep working, but reconnect so new players can join.
      if (!peer.destroyed) peer.reconnect();
    });
  }

  static async open(): Promise<HostRoom> {
    let lastError = 'Could not create a room. Please try again.';
    for (let attempt = 0; attempt < 6; attempt++) {
      const code = makeCode();
      const peer = new Peer(PREFIX + code, SERVER);
      const res = await new Promise<'ok' | 'taken' | { type?: string }>((resolve) => {
        const t = setTimeout(() => resolve({ type: 'network' }), 8000);
        peer.once('open', () => {
          clearTimeout(t);
          resolve('ok');
        });
        peer.once('error', (e: { type?: string }) => {
          clearTimeout(t);
          resolve(e.type === 'unavailable-id' ? 'taken' : e);
        });
      });
      if (res === 'ok') return new HostRoom(code, peer);
      peer.destroy();
      if (res !== 'taken') {
        if (!RETRYABLE.has(res.type ?? '')) throw new Error(friendlyError(res.type));
        lastError = friendlyError(res.type);
        await sleep(400 + attempt * 500);
      }
    }
    throw new Error(lastError);
  }

  send(id: string, msg: unknown) {
    const c = this.conns.get(id);
    if (c?.open) c.send(msg);
  }

  broadcast(msg: unknown) {
    for (const c of this.conns.values()) if (c.open) c.send(msg);
  }

  kick(id: string) {
    this.conns.get(id)?.close();
    this.conns.delete(id);
  }

  close() {
    for (const c of this.conns.values()) c.close();
    this.conns.clear();
    this.peer.destroy();
  }
}

export class GuestRoom {
  onMessage: (msg: unknown) => void = () => {};
  onClose: () => void = () => {};

  private constructor(
    private peer: Peer,
    private conn: DataConnection,
  ) {
    conn.on('data', (d) => this.onMessage(d));
    conn.on('close', () => this.onClose());
    conn.on('error', () => this.onClose());
  }

  /** Join with automatic retries when the matchmaking server is flaky. */
  static async join(code: string): Promise<GuestRoom> {
    let last: Error = new Error('Connection failed. Please try again.');
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        return await GuestRoom.joinOnce(code);
      } catch (e) {
        last = e as Error;
        if (!(e as { retry?: boolean }).retry) throw e;
        await sleep(400 + attempt * 500);
      }
    }
    throw last;
  }

  private static joinOnce(code: string): Promise<GuestRoom> {
    return new Promise((resolve, reject) => {
      const peer = new Peer(SERVER);
      let settled = false;
      const fail = (msg: string, retry = false) => {
        if (settled) return;
        settled = true;
        peer.destroy();
        reject(Object.assign(new Error(msg), { retry }));
      };
      const timer = setTimeout(() => fail('Timed out while joining. Check the code and try again.'), 15000);
      peer.on('error', (e: { type?: string }) => {
        clearTimeout(timer);
        fail(friendlyError(e.type), RETRYABLE.has(e.type ?? ''));
      });
      peer.once('open', () => {
        const conn = peer.connect(PREFIX + normalizeCode(code), { reliable: true });
        conn.once('open', () => {
          clearTimeout(timer);
          if (settled) return;
          settled = true;
          resolve(new GuestRoom(peer, conn));
        });
      });
    });
  }

  send(msg: unknown) {
    if (this.conn.open) this.conn.send(msg);
  }

  close() {
    this.conn.close();
    this.peer.destroy();
  }
}
