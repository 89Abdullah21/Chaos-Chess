import {
  accusablePieces,
  agentAvailability,
  canAccuse,
  fileOf,
  fullMove,
  inCheck,
  initialBoard,
  isAttacked,
  kingSquare,
  legalMoves,
  mineRanks,
  other,
  pliesToCollapse,
  rankOf,
  sqInBounds,
} from '../engine/engine';
import type { Action } from '../engine/actions';
import { viewFor } from '../engine/view';
import type { Color, GameState, Kind, Move, Piece, Settings, SetupChoice } from '../engine/types';

export type Level = 'easy' | 'medium' | 'hard';

const VALUE: Record<Kind, number> = { P: 100, N: 320, B: 330, R: 500, Q: 900, K: 0 };
const MATE = 100000;

/* ------------------------------------------------------------------ */
/* Fast make-move for search (no logs, no events, no deep clone)        */
/* ------------------------------------------------------------------ */

function advance(s: GameState) {
  s.ply += 1;
  s.turn = other(s.turn);
  const st = s.settings;
  if (st.shrink && s.hi - s.lo + 1 > 4 && s.ply % (st.shrinkEvery * 2) === 0) {
    s.lo += 1;
    s.hi -= 1;
    const lost: Record<Color, boolean> = { w: false, b: false };
    for (let sq = 0; sq < 64; sq++) {
      const p = s.board[sq];
      if (p && !sqInBounds(s, sq)) {
        if (p.kind === 'K') lost[p.color] = true;
        s.board[sq] = null;
      }
    }
    s.mines = s.mines.filter((m) => sqInBounds(s, m.sq));
    for (let sq = 0; sq < 64; sq++) {
      const p = s.board[sq];
      if (p && p.kind === 'P' && rankOf(sq) === (p.color === 'w' ? s.hi : s.lo)) s.board[sq] = { ...p, kind: 'Q', revealed: p.secretQueen || p.revealed };
    }
    if (lost.w || lost.b) {
      s.result = { winner: lost.w && lost.b ? null : lost.w ? 'b' : 'w', reason: '' };
    }
  }
}

function make(state: GameState, m: Move): GameState {
  const s: GameState = { ...state, board: state.board.slice() };
  const b = s.board;
  const mover = b[m.from]!;
  const p: Piece = { ...mover, moved: true };
  const capSq = m.flag === 'ep' ? rankOf(m.from) * 8 + fileOf(m.to) : m.to;
  const cap = b[capSq];
  b[capSq] = null;
  b[m.to] = p;
  b[m.from] = null;
  if (m.flag === 'castleK' || m.flag === 'castleQ') {
    const r = rankOf(m.from);
    const [rf, rt] = m.flag === 'castleK' ? [7, 5] : [0, 3];
    b[r * 8 + rt] = { ...b[r * 8 + rf]!, moved: true };
    b[r * 8 + rf] = null;
  }
  if (m.secret) {
    p.kind = 'Q';
    p.revealed = true;
  } else if (m.flag === 'promo') p.kind = 'Q';
  s.ep = m.flag === 'double' ? (m.from + m.to) / 2 : null;
  if (cap?.kind === 'K') {
    s.result = { winner: mover.color, reason: '' };
    return s;
  }
  const mi = s.mines.findIndex((x) => x.sq === m.to && x.owner !== p.color);
  if (mi >= 0) {
    s.mines = s.mines.filter((_, i) => i !== mi);
    if (p.kind !== 'K') b[m.to] = null;
  }
  advance(s);
  return s;
}

function wakeAgent(state: GameState, sq: number): GameState {
  const s: GameState = { ...state, board: state.board.slice() };
  s.board[sq] = { ...s.board[sq]!, color: s.turn, moved: true, secretQueen: false };
  s.agents = { ...s.agents, [s.turn]: { ...s.agents[s.turn], status: 'active' } };
  s.ep = null;
  advance(s);
  return s;
}

/* ------------------------------------------------------------------ */
/* Evaluation (from the side to move)                                  */
/* ------------------------------------------------------------------ */

function evaluate(s: GameState): number {
  const n = pliesToCollapse(s);
  const period = s.settings.shrinkEvery * 2;
  // Pieces fear the ring a few moves out; the king starts planning its escape from the first move.
  const danger = n === null ? 0 : Math.max(0, 1 - n / Math.min(period, 12)) ** 2;
  const kingDanger = n === null ? 0 : Math.max(0, 1 - n / period);
  const mid = (s.lo + s.hi) / 2;
  const ring = (r: number, f: number) => r === s.lo || r === s.hi || f === s.lo || f === s.hi;
  let score = 0;
  for (let sq = 0; sq < 64; sq++) {
    const p = s.board[sq];
    if (!p) continue;
    const r = rankOf(sq);
    const f = fileOf(sq);
    let v = p.secretQueen && !p.revealed ? VALUE.Q + 60 : VALUE[p.kind];
    const dist = Math.max(Math.abs(r - mid), Math.abs(f - mid));
    if (p.kind === 'P') v += (p.color === 'w' ? r - 1 : 6 - r) * 8 + (f >= 2 && f <= 5 ? 6 : 0);
    else if (p.kind === 'N' || p.kind === 'B') v += (3.5 - dist) * 8;
    else if (p.kind === 'K') v += s.settings.shrink ? (3.5 - dist) * 6 : 0;
    if (ring(r, f)) {
      if (p.kind === 'K' && kingDanger > 0) {
        v -= 3000 * kingDanger + 2500 * danger;
        // Reward open squares the king could step to off the ring.
        for (const [dr, df] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
          const rr = r + dr;
          const ff = f + df;
          if (rr > s.lo && rr < s.hi && ff > s.lo && ff < s.hi && !s.board[rr * 8 + ff]) v += 120 * kingDanger;
        }
      } else if (danger > 0) v -= v * 0.9 * danger;
    }
    score += p.color === s.turn ? v : -v;
  }
  return score;
}

/* ------------------------------------------------------------------ */
/* Search                                                              */
/* ------------------------------------------------------------------ */

function allMoves(s: GameState): Move[] {
  const out: Move[] = [];
  for (let sq = 0; sq < 64; sq++) if (s.board[sq]?.color === s.turn) out.push(...legalMoves(s, sq, true));
  return out;
}

function order(s: GameState, moves: Move[]): Move[] {
  const score = (m: Move) => {
    const cap = s.board[m.to];
    let v = 0;
    if (cap) v += 10 * VALUE[cap.kind] - VALUE[s.board[m.from]!.kind] + (cap.kind === 'K' ? 1e6 : 0);
    if (m.flag === 'promo') v += 800;
    if (m.secret) v -= 20;
    return v;
  };
  return moves.map((m) => [score(m), m] as const).sort((a, b) => b[0] - a[0]).map((x) => x[1]);
}

interface Ctx {
  deadline: number;
  aborted: boolean;
  nodes: number;
}

function terminal(s: GameState, ply: number): number | null {
  if (!s.result) return null;
  if (s.result.winner === null) return 0;
  return s.result.winner === s.turn ? MATE - ply : -MATE + ply;
}

function quiesce(s: GameState, alpha: number, beta: number, ply: number, qd: number, ctx: Ctx): number {
  const t = terminal(s, ply);
  if (t !== null) return t;
  const stand = evaluate(s);
  if (qd === 0 || stand >= beta) return stand;
  if (stand > alpha) alpha = stand;
  const caps = order(s, allMoves(s).filter((m) => s.board[m.to] || m.flag === 'ep'));
  for (const m of caps) {
    const v = -quiesce(make(s, m), -beta, -alpha, ply + 1, qd - 1, ctx);
    if (v >= beta) return v;
    if (v > alpha) alpha = v;
  }
  return alpha;
}

function negamax(s: GameState, depth: number, alpha: number, beta: number, ply: number, ctx: Ctx): number {
  const t = terminal(s, ply);
  if (t !== null) return t;
  if ((++ctx.nodes & 255) === 0 && performance.now() > ctx.deadline) ctx.aborted = true;
  if (ctx.aborted) return 0;
  if (depth === 0) return quiesce(s, alpha, beta, ply, 4, ctx);
  const moves = allMoves(s);
  if (!moves.length) return inCheck(s) ? -MATE + ply : 0;
  let best = -Infinity;
  for (const m of order(s, moves)) {
    const v = -negamax(make(s, m), depth - 1, -beta, -alpha, ply + 1, ctx);
    if (v > best) best = v;
    if (v > alpha) alpha = v;
    if (alpha >= beta) break;
  }
  return best;
}

type Option = { action: Action; next: GameState; key: string };

const LEVELS: Record<Level, { depth: number; ms: number; noise: number; blunder: number }> = {
  easy: { depth: 1, ms: 300, noise: 140, blunder: 0.22 },
  medium: { depth: 2, ms: 900, noise: 30, blunder: 0.03 },
  hard: { depth: 4, ms: 1800, noise: 0, blunder: 0 },
};

/** Pick an action for the side to move. Only uses what that side is allowed to know. */
export function chooseAction2(full: GameState, level: Level): Action {
  const me = full.turn;
  const s = viewFor(full, me);
  const cfg = LEVELS[level];

  // Spy hunt: an occasional, mostly blind guess (strong bots only).
  if (level === 'hard' && canAccuse(s) && fullMove(s) >= 6 && fullMove(s) <= 14 && Math.random() < 0.12) {
    const pawns = accusablePieces(s);
    if (pawns.length) return { t: 'accuse', sq: pawns[Math.floor(Math.random() * pawns.length)] };
  }

  const options: Option[] = allMoves(s).map((m) => ({
    action: { t: 'move', move: m, promo: 'Q' },
    next: make(s, m),
    key: `${m.from}-${m.to}`,
  }));
  if (agentAvailability(s) === 'ready') {
    const sq = s.board.findIndex((p) => p?.id === s.agents[me].targetId);
    if (sq >= 0 && s.board[sq]!.color !== me) {
      const b = s.board.slice();
      b[sq] = { ...b[sq]!, color: me };
      const k = kingSquare(b, me);
      // Waking is only allowed if it doesn't leave our own king in check.
      if (k < 0 || !isAttacked(s, b, k, other(me))) {
        options.push({ action: { t: 'agent' }, next: wakeAgent(s, sq), key: 'agent' });
      }
    }
  }
  if (!options.length) return { t: 'resign' };
  if (Math.random() < cfg.blunder) return options[Math.floor(Math.random() * options.length)].action;

  // Iterative deepening; keep the last fully searched depth.
  const start = performance.now();
  let scores = new Map<string, number>();
  for (let d = 1; d <= cfg.depth; d++) {
    const ctx: Ctx = { deadline: start + cfg.ms, aborted: false, nodes: 0 };
    const cur = new Map<string, number>();
    // Search the previous best first for better pruning.
    const sorted = [...options].sort((a, b) => (scores.get(b.key) ?? 0) - (scores.get(a.key) ?? 0));
    let alpha = -Infinity;
    for (const o of sorted) {
      const v = -negamax(o.next, d - 1, -Infinity, -alpha + 1, 1, ctx);
      if (ctx.aborted) break;
      cur.set(o.key, v);
      if (v > alpha) alpha = v;
    }
    if (ctx.aborted && d > 1) break;
    scores = cur;
  }

  let best: Option = options[0];
  let bestScore = -Infinity;
  for (const o of options) {
    const v = (scores.get(o.key) ?? -Infinity) + (Math.random() - 0.5) * 2 * cfg.noise;
    if (v > bestScore) {
      bestScore = v;
      best = o;
    }
  }
  return best.action;
}

/** Secret choices for a computer player. */
export function aiSetup(settings: Settings, c: Color): SetupChoice {
  const board = initialBoard(settings);
  const pick = <T,>(a: T[]) => a[Math.floor(Math.random() * a.length)];
  const own = board.filter((p): p is Piece => !!p && p.color === c && (p.kind === 'N' || p.kind === 'B' || p.kind === 'P'));
  const centralPawns = board.filter(
    (p): p is Piece => !!p && p.color === other(c) && p.kind === 'P' && Number(p.id.slice(2)) >= 2 && Number(p.id.slice(2)) <= 5,
  );
  const zone: number[] = [];
  for (const r of mineRanks(c)) for (let f = 1; f <= 6; f++) zone.push(r * 8 + f);
  const mines: number[] = [];
  while (mines.length < Math.min(settings.minesPerPlayer, zone.length)) {
    const sq = pick(zone);
    if (!mines.includes(sq)) mines.push(sq);
  }
  return {
    secretQueenId: settings.secretQueen ? pick(own).id : null,
    agentTargetId: settings.sleeperAgent ? pick(centralPawns).id : null,
    mines: settings.mines ? mines : [],
  };
}
