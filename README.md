# Chaos Chess

Two chess games in one web app:

- **2 Players, Chaos rules**: chess with a collapsing board, a secret queen, sleeper agents, spy hunts and hidden mines.
- **4 Players**: classic free-for-all chess on the 14×14 cross-shaped board.

Both modes can be played against the computer (Beginner, Intermediate or Advanced) or with friends, either on the same screen or online with a room code.

## Run it

```bash
npm install
npm run dev      # open the printed http://localhost:5173 link
npm test         # engine + computer-player tests
npm run build    # production build in dist/
```

## Deploy on Vercel

This is a static Vite app, so no server is needed. Import the GitHub repo in Vercel and it detects Vite automatically (build command `npm run build`, output folder `dist`).

## How online rooms work

- The host clicks **Create online room** and gets a 6-character code, plus an invite link (`?join=CODE`).
- A friend pastes the code into **Have a room code?** on the home screen and clicks **Join room**.
- Players connect browser-to-browser over WebRTC (PeerJS). The free public PeerJS server only introduces the players to each other. Game data then flows directly between browsers.
- The host's browser runs the game and checks every move. In 2-player games each player is only sent what they're allowed to see, so the opponent's secrets stay hidden.
- In a 4-player room, empty seats are filled by computers when the host starts. If a player drops out mid-game, a computer takes over their pieces.

The free PeerJS server can be unreliable on some networks. To use your own PeerJS server, set these variables when you build (in Vercel: Project Settings → Environment Variables):

| Variable | Example |
| --- | --- |
| `VITE_PEER_HOST` | `peer.example.com` |
| `VITE_PEER_PORT` | `443` |
| `VITE_PEER_PATH` | `/` |
| `VITE_PEER_SECURE` | `true` |

## Chaos rules (2 players)

Each rule can be switched on or off.

- **Collapsing Board**: every N moves the outer ring disappears (8×8 → 6×6 → 4×4). The ring glows red for the last 2 moves. Pieces on it are lost, and a king on it loses the game.
- **Secret Queen**: each player secretly crowns one piece (not the king or queen). It can make a queen move at any time, and its first queen move reveals it.
- **Sleeper Agent**: each player secretly picks one enemy pawn. From move 10 you can use your turn to wake it, and it switches sides.
- **Spy Hunt**: once per game, use your turn to accuse one of your own pawns. If you're right, the enemy agent is neutralized, and they only find out when waking it fails.
- **Hidden Mines**: each player hides 2 mines on the empty middle rows of the opponent's half. An enemy piece that ends its move on one is destroyed. Kings disarm mines instead of exploding.

## Four-player rules

Turns go clockwise: Red, Blue, Yellow, Green. Pieces move as in normal chess, with castling but no en passant. Pawns promote to a queen on the 8th rank (just past the middle of the board). A player who is checkmated or stalemated on their turn is out, and their pieces leave the board. The last king standing wins.

## Code layout

- `src/engine/`: 2-player chaos rules engine, an action reducer, and per-player views that hide the opponent's secrets
- `src/engine4/`: 4-player rules engine
- `src/ai/`: computer players, which run in a Web Worker so the board never stutters
- `src/net/`: room codes and peer-to-peer connections
- `src/session/`: one interface for same-screen, vs-computer, online host and online guest games
- `src/ui/`: React screens and boards
