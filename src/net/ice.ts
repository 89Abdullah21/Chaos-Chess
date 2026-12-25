/**
 * How browsers find a direct route to each other. STUN servers cover most home
 * networks. Strict ones (many mobile carriers and offices) also need a TURN
 * server to pass the traffic on. TURN logins are short-lived, so the page asks
 * for fresh ones: from this site's own /api/ice by default (see api/ice.js), or
 * from the address in VITE_ICE_URL. A fixed TURN server can be set instead with
 * VITE_TURN_URL, VITE_TURN_USERNAME and VITE_TURN_CREDENTIAL at build time.
 */
const env = import.meta.env;

const FIXED: RTCIceServer[] = [
  // PeerJS's built-in TURN servers no longer exist, so list working STUN servers only.
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] },
  ...(env.VITE_TURN_URL
    ? [
        {
          urls: String(env.VITE_TURN_URL).split(',').map((s) => s.trim()).filter(Boolean),
          username: String(env.VITE_TURN_USERNAME ?? ''),
          credential: String(env.VITE_TURN_CREDENTIAL ?? ''),
        },
      ]
    : []),
];

export const ICE: RTCConfiguration = { iceServers: FIXED };

const SOURCE = String(env.VITE_ICE_URL ?? 'api/ice');
/** Logins last hours; asking again this often keeps them fresh without pestering the server. */
const ASK_EVERY_MS = 30 * 60_000;
/** After an answer that was no use, how soon to ask again. */
const RETRY_MS = 60_000;
const TIMEOUT_MS = 6000;
const MAX_SERVERS = 8;
const MAX_URLS = 12;

let handedOut: RTCIceServer[] = [];
let askedAt = -Infinity;

/** The servers for a new voice connection: the fixed ones, plus any TURN servers handed out so far. */
export const iceConfig = (): RTCConfiguration => ({ iceServers: [...FIXED, ...handedOut] });

/** Ask for TURN servers, unless that was done lately. Never fails: without an answer, calls do without. */
export async function refreshIce(now = Date.now()): Promise<void> {
  if (!SOURCE || typeof location === 'undefined' || now - askedAt < ASK_EVERY_MS) return;
  askedAt = now;
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), TIMEOUT_MS);
  let useful = false;
  try {
    const res = await fetch(SOURCE, { cache: 'no-store', signal: stop.signal });
    // A site without the endpoint answers with a web page or an error instead.
    if (res.ok && /json/i.test(res.headers.get('content-type') ?? '')) {
      const servers = cleanIce(await res.json());
      useful = servers.length > 0;
      // An empty answer does not throw away logins that still work.
      if (useful || !handedOut.length) handedOut = servers;
    }
  } catch {
    /* offline, or no such endpoint */
  } finally {
    if (!useful) askedAt = now - ASK_EVERY_MS + RETRY_MS;
    clearTimeout(timer);
  }
}

/** Keeps the well-formed STUN and TURN entries of a server list, given bare or as `{ iceServers }`. */
export function cleanIce(raw: unknown): RTCIceServer[] {
  const inner = (raw as { iceServers?: unknown } | null)?.iceServers;
  const list: unknown[] = Array.isArray(raw) ? raw : Array.isArray(inner) ? inner : [];
  const out: RTCIceServer[] = [];
  for (const s of list.slice(0, MAX_SERVERS)) {
    if (typeof s !== 'object' || s === null) continue;
    const { urls, username, credential } = s as Record<string, unknown>;
    const good = (Array.isArray(urls) ? urls : [urls])
      // Browsers refuse port 53, and waiting on it slows every connection down.
      .filter((u): u is string => typeof u === 'string' && /^(stun|turns?):[^\s]{1,200}$/i.test(u) && !/:53(\?|$)/.test(u))
      .slice(0, MAX_URLS);
    const login = typeof username === 'string' && typeof credential === 'string' && username.length <= 512 && credential.length <= 512;
    // A browser refuses the whole list, and with it the call, over a TURN address that has no login.
    const usable = login ? good : good.filter((u) => /^stun:/i.test(u));
    if (!usable.length) continue;
    out.push({ urls: usable, ...(login ? { username, credential } : {}) });
  }
  return out;
}
