<div align="center">

<img src="src/ui/pieces/wR.svg" width="52" alt=""><img src="src/ui/pieces/wN.svg" width="52" alt=""><img src="src/ui/pieces/wQ.svg" width="68" alt=""><img src="src/ui/pieces/wK.svg" width="68" alt=""><img src="src/ui/pieces/wB.svg" width="52" alt=""><img src="src/ui/pieces/wP.svg" width="52" alt="">

# Chaos Chess

### Chess with secrets, spies and a shrinking board.

![React](https://img.shields.io/badge/React_19-141920?style=for-the-badge&logo=react&logoColor=61DAFB)
![TypeScript](https://img.shields.io/badge/TypeScript-141920?style=for-the-badge&logo=typescript&logoColor=3178C6)
![Vite](https://img.shields.io/badge/Vite_7-141920?style=for-the-badge&logo=vite&logoColor=9B8CFF)
![WebRTC](https://img.shields.io/badge/WebRTC-141920?style=for-the-badge&logo=webrtc&logoColor=white)
![Vitest](https://img.shields.io/badge/Vitest-141920?style=for-the-badge&logo=vitest&logoColor=6E9F18)

[🎮 Game modes](#-game-modes) · [🌀 Chaos rules](#-chaos-rules) · [🚀 Quick start](#-quick-start) · [🌐 Online play](#-online-play) · [☁️ Deploy](#%EF%B8%8F-deploy-on-vercel)

<img src="docs/screenshots/chaos-game.png" width="860" alt="A two-player chaos game showing White's secret queen, sleeper agent and two hidden mines">

</div>

That harmless pawn might be a queen. One of your own pawns might be working for the enemy. And in a few moves, the edge of the board is going to fall off.

## 🎮 Game modes

| | ⚔️ 2 players | 👑 4 players |
| --- | --- | --- |
| **Board** | 8×8, and shrinking | 14×14 cross |
| **Rules** | Chess plus five chaos rules | Classic free-for-all |
| **Goal** | Take down the enemy king | Be the last king standing |

Play either mode your way:

- 🤖 **Computer:** Beginner, Intermediate or Advanced
- 🌍 **Random opponent:** (2 players) get matched with anyone online who picked the same rules
- 🌐 **Friends online:** create a room and share its code
- 🖥️ **Same screen:** pass one device around

Two-player games come in two types:

- ♜ **Classic setup:** pieces start on their usual squares.
- 🎲 **Random pieces:** the back-row pieces are shuffled before every game, including rematches. Both players get the same arrangement, pawns start as usual, and there is no castling.

## 🌀 Chaos rules

Switch each rule on or off before a two-player game.

| Rule | What happens |
| --- | --- |
| 🧱 **Collapsing Board** | The outer ring falls away every 6, 8, 10 or 12 moves (8×8 → 6×6 → 4×4). It glows red for the last 2 moves. Pieces on it are lost, and a king on it loses the game. |
| 👸 **Secret Queen** | Secretly crown one of your pieces (not the king or queen). It can make a queen move at any time, but the first one reveals it. The board marks only its normal moves; to move it like a queen, just tap the square. |
| 🕵️ **Sleeper Agent** | Secretly pick an enemy pawn. From move 10, spend a turn to wake it and it switches to your side. |
| 🔍 **Spy Hunt** | Once per game, spend a turn to accuse one of your own pawns. If you're right, the agent is neutralized, and your opponent only finds out when waking it fails. |
| 💣 **Hidden Mines** | Hide 2 mines on the empty middle rows of your opponent's half. An enemy piece that stops on one is destroyed. Kings disarm them instead. |

<div align="center">
<img src="docs/screenshots/secret-setup.png" width="49%" alt="Secret setup: choosing where to hide two mines">
<img src="docs/screenshots/chaos-rules.png" width="49%" alt="Choosing an opponent and switching chaos rules on or off">
</div>

## 👑 Four-player rules

<div align="center">
<img src="docs/screenshots/four-player.png" width="760" alt="Four-player chess on a cross-shaped board">
</div>

- 🔄 Turns go clockwise: 🔴 Red → 🔵 Blue → 🟡 Yellow → 🟢 Green.
- ♟️ Pieces move as in normal chess, with castling but no en passant.
- ⬆️ Pawns promote to a queen on the 8th rank, just past the middle of the board.
- ☠️ If you are checkmated or stalemated on your turn, you're out and your pieces leave the board.
- 🏆 The last king standing wins.

## 🚀 Quick start

You need [Node.js](https://nodejs.org) 20.19+ or 22.12+.

```bash
git clone https://github.com/89Abdullah21/Chaos-Chess.git
cd Chaos-Chess
npm install
npm run dev
```

Then open the printed link, usually <http://localhost:5173>.

| Command | What it does |
| --- | --- |
| `npm run dev` | Start the development server |
| `npm test` | Test the rules engines and computer players |
| `npm run build` | Type-check and build into `dist/` |
| `npm run preview` | Preview the production build |

## 🌐 Online play

1. **Host:** pick a mode, choose **Friends online** and click **Create room**.
2. **Share:** send your friends the 6-character code or the invite link.
3. **Join:** friends enter the code under **Join a friend** on the home screen.

```mermaid
flowchart LR
    S(["PeerJS server"]) -. "introduces players" .-> H
    S -. "introduces players" .-> G
    H["Host's browser<br/>runs the game, checks every move"] <== "moves over WebRTC" ==> G["Friend's browser"]
```

- 🔁 **Works across networks.** If two browsers can't connect directly, the game switches to a relay through public MQTT servers. Messages are encrypted with a key made from the room code. That keeps a relayed game private from casual listeners; a six-letter code is not strong enough to stop a determined attacker with fast hardware, so don't type anything in chat that must stay secret. Rooms made by matchmaking use a much longer code.
- 📞 **Voice that starts with the game.** In online games, voice comes on by itself when the game starts, with nobody to call and nothing to answer. Each player has two switches: **Mic** (mute yourself) and **Speaker** (stop hearing the others). The browser asks for the microphone the first time; a player who says no can still listen. If the connection drops, it comes back by itself.
- 🛰️ **Voice that connects anywhere.** Sound goes straight from browser to browser when the networks allow it. When they don't (common on mobile data and office networks), voice moves to the relay by itself and shows a **Relay** tag: it still works, with about half a second of delay and plainer sound. Relayed sound is encrypted with keys only the players in the game hold.
- 🤫 **Secrets stay hidden.** In two-player games, the host's browser sends the guest only what they're allowed to see.
- 🔄 **Rematch in the same room.** In two-player games, the rematch starts once both players agree. In four-player games, the host starts it and guests can ask for one.
- 🌍 **Matchmaking without a server.** Players looking for a random opponent meet in a lobby on the same public MQTT servers. There is one lobby per combination of rules. Leaving a matched game counts as a loss.
- 🤖 **Empty seats get filled.** In four-player rooms, computers take any free seats and replace players who drop out.

<details>
<summary><b>🔧 Use your own servers</b></summary>

<br>

The free public PeerJS server can be unreliable on some networks. To use your own, set these variables when you build (in Vercel: Project Settings → Environment Variables):

| Variable | Example |
| --- | --- |
| `VITE_PEER_HOST` | `peer.example.com` |
| `VITE_PEER_PORT` | `443` |
| `VITE_PEER_PATH` | `/` |
| `VITE_PEER_SECURE` | `true` |
| `VITE_TURN_URL` | `turn:turn.example.com:3478` (optional; a fixed TURN server for voice calls) |
| `VITE_TURN_USERNAME` | `user` |
| `VITE_TURN_CREDENTIAL` | `password` (visible to players, so use a limited one) |
| `VITE_ICE_URL` | `https://example.com/ice` (optional; another address to ask for TURN servers instead of the game's own `/api/ice`. It must answer with JSON like `{ "iceServers": [...] }` and allow requests from the game's site) |
| `VITE_RELAY_URLS` | `wss://mqtt.example.com/mqtt` (comma-separated MQTT brokers for the relay) |

The default relay server (`broker.emqx.io`) is a free public test server with no promise that it stays up. It is fine for playing with friends. For a game with many players, run your own MQTT broker and set `VITE_RELAY_URLS`.

</details>

<details>
<summary><b>📞 Clearer voice calls on strict networks (optional)</b></summary>

<br>

Calls work without any setup. With a TURN server, calls on strict networks also get the direct route's quality: clearer sound and no delay. The game can hand out short-lived logins for Cloudflare's TURN service, which has a free allowance:

1. In the Cloudflare dashboard, open **Realtime → TURN Server** and create a TURN key. Copy its **ID** and its **API token**.
2. In Vercel, open **Project Settings → Environment Variables** and add `TURN_KEY_ID` and `TURN_KEY_API_TOKEN`.
3. Redeploy.

To check it worked, type or paste `https://<your-site>/api/ice` into the browser's address bar (following a link to it from another site shows an empty list): the answer should list `turn:` addresses. An empty list means the two variables are missing or wrong. A line starting `TURN:` in the Vercel logs means Cloudflare refused them; no such line means they are not set in this deployment, so check the two names and redeploy.

The token stays on the server: [`api/ice.js`](api/ice.js) uses it to make a login that lasts a day, and only that reaches the players. Anyone who visits the site can get such a login, and calls that go through TURN count against your Cloudflare allowance (1,000 GB a month is free, then it is billed), so set a billing alert there. Deleting the TURN key switches it all off.

</details>

## ☁️ Deploy on Vercel

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https://github.com/89Abdullah21/Chaos-Chess)

Chaos Chess is a static Vite app, so it needs no game server. Its one server function, [`api/ice.js`](api/ice.js), is optional and does nothing until you set it up for voice calls. The button deploys your own copy. You can also import the repo in Vercel, which detects the build command (`npm run build`) and output folder (`dist`).

## 🗂️ Code layout

```text
src/
├── engine/    ♟️  2-player chaos rules, and views that hide the opponent's secrets
├── engine4/   👑  4-player rules
├── ai/        🤖  computer players, run in a Web Worker so the board stays smooth
├── net/       🌐  room codes and peer-to-peer connections
├── session/   🔌  one interface for local, computer and online games
├── voice/     📞  voice calls through the relay: sound coding, timing and encryption
└── ui/        🎨  React screens, boards and pieces
api/           ☁️  optional server function that hands out TURN logins for voice calls
```

## 🙏 Credits

Chess pieces by **Colin M.L. Burnett**, used under the BSD license. See the [artwork credits](src/ui/pieces/CREDITS.md).

<div align="center">
<br>
<b>Trust no pawn.</b> ♟️
</div>
