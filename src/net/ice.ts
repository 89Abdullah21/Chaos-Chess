/**
 * How browsers find a direct route to each other. STUN covers most home
 * networks. Strict ones (some offices and mobile carriers) also need a TURN
 * server to pass the traffic on: set VITE_TURN_URL, VITE_TURN_USERNAME and
 * VITE_TURN_CREDENTIAL at build time to add one.
 */
const env = import.meta.env;

export const ICE: RTCConfiguration = {
  iceServers: [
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
  ],
};
