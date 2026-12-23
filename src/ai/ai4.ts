import {
  N,
  ORDER,
  allLegal4,
  attackedBy,
  file4,
  inCheck4,
  nextAlive,
  rank4,
  type Kind4,
  type Move4,
  type P4,
  type Piece4,
  type State4,
} from '../engine4/engine4';
import type { Level } from './ai2';

const VALUE: Record<Kind4, number> = { P: 100, N: 300, B: 320, R: 500, Q: 900, K: 3000 };

function after(board: (Piece4 | null)[], m: Move4): (Piece4 | null)[] {
  const b = board.slice();
  const p = b[m.from]!;
  b[m.to] = m.promo && p.kind === 'P' ? { ...p, kind: 'Q' } : p;
  b[m.from] = null;
  if (m.castle) {
    b[m.castle.rookTo] = b[m.castle.rookFrom];
    b[m.castle.rookFrom] = null;
  }
  return b;
}

const enemies = (s: State4, me: P4) => ORDER.filter((o) => o !== me && s.alive[o]);
const hit = (b: (Piece4 | null)[], sq: number, by: P4[]) => by.some((o) => attackedBy(b, sq, o));

/** Rough value of a move for `me` (one ply plus a quick look at threats). */
function score(s: State4, m: Move4, me: P4, level: Level): number {
  const p = s.board[m.from]!;
  const cap = s.board[m.to];
  const foes = enemies(s, me);
  const b = after(s.board, m);
  let v = 0;
  if (cap) v += VALUE[cap.kind] * (cap.kind === 'K' ? 10 : 1);
  if (m.promo) v += 800;

  // Is the moved piece left hanging?
  const moved = b[m.to]!;
  if (hit(b, m.to, foes)) {
    const defended = attackedBy(b.map((x, i) => (i === m.to ? null : x)), m.to, me);
    v -= VALUE[moved.kind] * (defended ? 0.45 : 0.95);
  }
  // Anything else of ours now hanging (e.g. a discovered attack)?
  if (level !== 'easy') {
    let worst = 0;
    for (let sq = 0; sq < N * N; sq++) {
      const q = b[sq];
      if (!q || q.color !== me || sq === m.to || q.kind === 'K') continue;
      if (hit(b, sq, foes) && !attackedBy(b, sq, me)) worst = Math.max(worst, VALUE[q.kind]);
    }
    v -= worst * 0.6;
  }
  // Was the moving piece in danger where it stood? Escaping is good.
  if (hit(s.board, m.from, foes) && p.kind !== 'K') v += VALUE[p.kind] * 0.5;

  // Checks, centre and development.
  for (const o of foes) {
    const k = b.findIndex((x) => x?.color === o && x.kind === 'K');
    if (k >= 0 && attackedBy(b, k, me)) v += level === 'hard' ? 60 : 30;
  }
  const r = rank4(m.to);
  const f = file4(m.to);
  const centre = 6.5 - Math.max(Math.abs(r - 6.5), Math.abs(f - 6.5));
  if (p.kind !== 'K') v += centre * (p.kind === 'P' ? 3 : 5);
  else v -= 15; // keep the king home
  if (!p.moved && (p.kind === 'N' || p.kind === 'B')) v += 18;

  // Hard: what will the very next player do to us right after this?
  if (level === 'hard') {
    const nxt = nextAlive(s, me);
    if (nxt !== me) {
      let threat = 0;
      for (let sq = 0; sq < N * N; sq++) {
        const q = b[sq];
        if (q && q.color === me && attackedBy(b, sq, nxt)) {
          const defended = attackedBy(b.map((x, i) => (i === sq ? null : x)), sq, me);
          threat = Math.max(threat, VALUE[q.kind] * (defended ? 0.3 : 1));
        }
      }
      v -= threat * 0.5;
      const ks = b.findIndex((x) => x?.color === me && x.kind === 'K');
      if (ks >= 0 && hit(b, ks, foes)) v -= 400;
    }
  }
  return v;
}

export function chooseMove4(s: State4, level: Level): Move4 | null {
  const me = s.turn;
  const moves = allLegal4(s);
  if (!moves.length) return null;
  if (level === 'easy' && Math.random() < 0.35) return moves[Math.floor(Math.random() * moves.length)];
  const noise = level === 'easy' ? 120 : level === 'medium' ? 25 : 4;
  let best = moves[0];
  let bestV = -Infinity;
  for (const m of moves) {
    const v = score(s, m, me, level) + (Math.random() - 0.5) * 2 * noise;
    if (v > bestV) {
      bestV = v;
      best = m;
    }
  }
  return best;
}

export { inCheck4 };
