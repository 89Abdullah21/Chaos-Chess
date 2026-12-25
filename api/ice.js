// Gives the game's pages short-lived TURN servers, so voice calls can connect
// directly even on strict networks (mobile data, offices). Vercel serves this
// file at /api/ice. It is optional: until the two settings below exist it
// answers with an empty list, and calls that cannot connect directly use the
// game's built-in relay instead.
//
// To switch it on, create a TURN key in the Cloudflare dashboard (Realtime →
// TURN Server), then add these in Vercel → Project → Settings → Environment
// Variables and redeploy:
//   TURN_KEY_ID          the key's ID
//   TURN_KEY_API_TOKEN   the key's secret token (shown once, when the key is made)

export const config = { maxDuration: 10 };

/** How long a handed-out login keeps working: a day, so it outlasts any sitting. */
const TTL_SECONDS = 24 * 60 * 60;

const headers = { 'Cache-Control': 'no-store' };
const answer = (iceServers) => Response.json({ iceServers }, { headers });

export default {
  async fetch(request) {
    if (request.method !== 'GET') {
      return Response.json({ error: 'method_not_allowed' }, { status: 405, headers: { ...headers, Allow: 'GET' } });
    }
    // Other websites' pages get nothing. (Browsers say where a request comes from.)
    // Opening this address in a browser tab still shows the real answer, to check the set-up.
    const site = request.headers.get('sec-fetch-site');
    if (site === 'cross-site' || site === 'same-site') return answer([]);
    const id = process.env.TURN_KEY_ID;
    const token = process.env.TURN_KEY_API_TOKEN;
    if (!id || !token) return answer([]);
    try {
      const res = await fetch(
        `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(id)}/credentials/generate-ice-servers`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ ttl: TTL_SECONDS }),
          signal: AbortSignal.timeout(8000),
        },
      );
      if (!res.ok) {
        // Shows in the Vercel logs: usually a wrong TURN_KEY_ID or TURN_KEY_API_TOKEN.
        console.error('TURN: Cloudflare answered', res.status);
        return answer([]);
      }
      const { iceServers } = await res.json();
      return answer(Array.isArray(iceServers) ? iceServers : []);
    } catch (e) {
      // Cloudflare could not be reached: calls still work, through the relay.
      console.error('TURN: could not reach Cloudflare:', e instanceof Error ? e.name : 'error');
      return answer([]);
    }
  },
};
