/**
 * Classic four-player chess (free-for-all) on the 14×14 cross board.
 * Red (bottom) → Blue (left) → Yellow (top) → Green (right), clockwise.
 * Checkmated or stalemated players are eliminated and their pieces leave the board.
 * Last player standing wins. Pawns promote to a queen on the 8th rank (the far side of the centre).
 */

export type P4 = 'r' | 'b' | 'y' | 'g';
export type Kind4 = 'K' | 'Q' | 'R' | 'B' | 'N' | 'P';

export interface Piece4 {
  id: string;
  color: P4;
  kind: Kind4;
  moved: boolean;
}

export interface Move4 {
  from: number;
  to: number;
  castle?: { rookFrom: number; rookTo: number };
  promo?: boolean;
}

export interface Event4 {
  text: string;
  kind: 'out' | 'check' | 'capture-king';
}

export interface State4 {
  board: (Piece4 | null)[];
  turn: P4;
  alive: Record<P4, boolean>;
  ply: number;
  lastMove: { from: number; to: number } | null;
  captured: Record<P4, Piece4[]>;
  log: { color: P4; text: string; special?: boolean }[];
  events: Event4[];
  eventSeq: number;
  result: { winner: P4 | null; reason: string } | null;
  /** Players in the order they were knocked out. */
  out: P4[];
}

export const N = 14;
export const ORDER: P4[] = ['r', 'b', 'y', 'g'];
export const NAMES: Record<P4, string> = { r: 'Red', b: 'Blue', y: 'Yellow', g: 'Green' };

export const sq4 = (r: number, f: number) => r * N + f;
export const rank4 = (sq: number) => Math.floor(sq / N);
export const file4 = (sq: number) => sq % N;
export const onBoard = (r: number, f: number) =>
  r >= 0 && r < N && f >= 0 && f < N && !((r < 3 || r > 10) && (f < 3 || f > 10));
export const sqName4 = (sq: number) => 'abcdefghijklmn'[file4(sq)] + (rank4(sq) + 1);

/** Forward direction of each side's pawns as [dRank, dFile]. */
const FWD: Record<P4, [number, number]> = { r: [1, 0], y: [-1, 0], b: [0, 1], g: [0, -1] };

const KNIGHT = [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]];
const ROOK = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const BISHOP = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
const ALL = [...ROOK, ...BISHOP];

export function nextAlive(s: Pick<State4, 'alive'>, c: P4): P4 {
  let i = ORDER.indexOf(c);
  for (let k = 0; k < 4; k++) {
    i = (i + 1) % 4;
    if (s.alive[ORDER[i]]) return ORDER[i];
  }
  return c;
}

/* ------------------------------------------------------------------ */
/* Setup                                                               */
/* ------------------------------------------------------------------ */

export function createGame4(): State4 {
  const board: (Piece4 | null)[] = Array(N * N).fill(null);
  const back1: Kind4[] = ['R', 'N', 'B', 'Q', 'K', 'B', 'N', 'R'];
  const back2: Kind4[] = ['R', 'N', 'B', 'K', 'Q', 'B', 'N', 'R'];
  const put = (sq: number, color: P4, kind: Kind4, i: number) => {
    board[sq] = { id: `${color}${kind}${i}`, color, kind, moved: false };
  };
  for (let i = 0; i < 8; i++) {
    const x = 3 + i;
    put(sq4(0, x), 'r', back1[i], i);
    put(sq4(1, x), 'r', 'P', i);
    put(sq4(13, x), 'y', back2[i], i);
    put(sq4(12, x), 'y', 'P', i);
    put(sq4(x, 0), 'b', back2[i], i);
    put(sq4(x, 1), 'b', 'P', i);
    put(sq4(x, 13), 'g', back1[i], i);
    put(sq4(x, 12), 'g', 'P', i);
  }
  return {
    board,
    turn: 'r',
    alive: { r: true, b: true, y: true, g: true },
    ply: 0,
    lastMove: null,
    captured: { r: [], b: [], y: [], g: [] },
    log: [],
    events: [],
    eventSeq: 0,
    result: null,
    out: [],
  };
}

/* ------------------------------------------------------------------ */
/* Attacks & moves                                                     */
/* ------------------------------------------------------------------ */

export function attackedBy(board: (Piece4 | null)[], sq: number, by: P4): boolean {
  const r = rank4(sq);
  const f = file4(sq);
  // Pawns: a `by` pawn at q attacks q + fwd ± side.
  const [fr, ff] = FWD[by];
  for (const side of [-1, 1]) {
    const pr = r - fr - (ff !== 0 ? side : 0);
    const pf = f - ff - (fr !== 0 ? side : 0);
    if (onBoard(pr, pf)) {
      const p = board[sq4(pr, pf)];
      if (p && p.color === by && p.kind === 'P') return true;
    }
  }
  for (const [dr, df] of KNIGHT) {
    if (!onBoard(r + dr, f + df)) continue;
    const p = board[sq4(r + dr, f + df)];
    if (p && p.color === by && p.kind === 'N') return true;
  }
  for (const [dr, df] of ALL) {
    if (!onBoard(r + dr, f + df)) continue;
    const p = board[sq4(r + dr, f + df)];
    if (p && p.color === by && p.kind === 'K') return true;
  }
  for (const [dr, df] of ALL) {
    const diag = dr !== 0 && df !== 0;
    let rr = r + dr;
    let ff2 = f + df;
    while (onBoard(rr, ff2)) {
      const p = board[sq4(rr, ff2)];
      if (p) {
        if (p.color === by && (p.kind === 'Q' || (diag ? p.kind === 'B' : p.kind === 'R'))) return true;
        break;
      }
      rr += dr;
      ff2 += df;
    }
  }
  return false;
}

export const kingSq4 = (board: (Piece4 | null)[], c: P4) => board.findIndex((p) => p?.color === c && p.kind === 'K');

export function inCheck4(s: Pick<State4, 'board' | 'alive'>, c: P4): boolean {
  const k = kingSq4(s.board, c);
  if (k < 0) return false;
  return ORDER.some((o) => o !== c && s.alive[o] && attackedBy(s.board, k, o));
}

/** Pawn promotion line: the 8th rank counted from the owner's side. */
function promotes(c: P4, r: number, f: number) {
  return c === 'r' ? r === 7 : c === 'y' ? r === 6 : c === 'b' ? f === 7 : f === 6;
}

function pseudo(s: State4, from: number): Move4[] {
  const p = s.board[from];
  if (!p) return [];
  const r = rank4(from);
  const f = file4(from);
  const out: Move4[] = [];
  const add = (to: number) => out.push({ from, to });
  const target = (rr: number, ff: number) => {
    if (!onBoard(rr, ff)) return false;
    const q = s.board[sq4(rr, ff)];
    return !q || q.color !== p.color;
  };

  const slide = (dirs: number[][]) => {
    for (const [dr, df] of dirs) {
      let rr = r + dr;
      let ff = f + df;
      while (onBoard(rr, ff)) {
        const q = s.board[sq4(rr, ff)];
        if (q && q.color === p.color) break;
        add(sq4(rr, ff));
        if (q) break;
        rr += dr;
        ff += df;
      }
    }
  };

  switch (p.kind) {
    case 'N':
      for (const [dr, df] of KNIGHT) if (target(r + dr, f + df)) add(sq4(r + dr, f + df));
      break;
    case 'B':
      slide(BISHOP);
      break;
    case 'R':
      slide(ROOK);
      break;
    case 'Q':
      slide(ALL);
      break;
    case 'K': {
      for (const [dr, df] of ALL) if (target(r + dr, f + df)) add(sq4(r + dr, f + df));
      if (!p.moved && !inCheck4(s, p.color)) out.push(...castles(s, from, p));
      break;
    }
    case 'P': {
      const [fr, ff] = FWD[p.color];
      const r1 = r + fr;
      const f1 = f + ff;
      const start = p.color === 'r' ? r === 1 : p.color === 'y' ? r === 12 : p.color === 'b' ? f === 1 : f === 12;
      if (onBoard(r1, f1) && !s.board[sq4(r1, f1)]) {
        out.push({ from, to: sq4(r1, f1), promo: promotes(p.color, r1, f1) });
        const r2 = r1 + fr;
        const f2 = f1 + ff;
        if (start && onBoard(r2, f2) && !s.board[sq4(r2, f2)]) out.push({ from, to: sq4(r2, f2) });
      }
      for (const side of [-1, 1]) {
        const rr = r1 + (ff !== 0 ? side : 0);
        const fc = f1 + (fr !== 0 ? side : 0);
        if (!onBoard(rr, fc)) continue;
        const q = s.board[sq4(rr, fc)];
        if (q && q.color !== p.color) out.push({ from, to: sq4(rr, fc), promo: promotes(p.color, rr, fc) });
      }
      break;
    }
  }
  return out;
}

function castles(s: State4, from: number, k: Piece4): Move4[] {
  const out: Move4[] = [];
  const vertical = k.color === 'b' || k.color === 'g'; // back line runs along ranks
  const line = vertical ? file4(from) : rank4(from);
  const pos = vertical ? rank4(from) : file4(from);
  const at = (x: number) => (vertical ? sq4(x, line) : sq4(line, x));
  const safe = (x: number) => !ORDER.some((o) => o !== k.color && s.alive[o] && attackedBy(s.board, at(x), o));
  for (const rookPos of [3, 10]) {
    const rook = s.board[at(rookPos)];
    if (!rook || rook.color !== k.color || rook.kind !== 'R' || rook.moved) continue;
    const dir = rookPos > pos ? 1 : -1;
    let clear = true;
    for (let x = pos + dir; x !== rookPos; x += dir) if (s.board[at(x)]) clear = false;
    if (!clear || !safe(pos + dir) || !safe(pos + 2 * dir)) continue;
    out.push({ from, to: at(pos + 2 * dir), castle: { rookFrom: at(rookPos), rookTo: at(pos + dir) } });
  }
  return out;
}

function simulate(board: (Piece4 | null)[], m: Move4): (Piece4 | null)[] {
  const b = board.slice();
  b[m.to] = b[m.from];
  b[m.from] = null;
  if (m.castle) {
    b[m.castle.rookTo] = b[m.castle.rookFrom];
    b[m.castle.rookFrom] = null;
  }
  return b;
}

export function legalMoves4(s: State4, from: number): Move4[] {
  const p = s.board[from];
  if (!p || p.color !== s.turn || s.result) return [];
  return pseudo(s, from).filter((m) => {
    const t = s.board[m.to];
    if (t && t.kind === 'K') return true; // taking a king is always allowed
    const b = simulate(s.board, m);
    const k = kingSq4(b, p.color);
    return k < 0 || !ORDER.some((o) => o !== p.color && s.alive[o] && attackedBy(b, k, o));
  });
}

export function allLegal4(s: State4): Move4[] {
  const out: Move4[] = [];
  for (let sq = 0; sq < N * N; sq++) if (s.board[sq]?.color === s.turn) out.push(...legalMoves4(s, sq));
  return out;
}

/* ------------------------------------------------------------------ */
/* Turn flow                                                           */
/* ------------------------------------------------------------------ */

function eliminate(s: State4, c: P4, why: string) {
  if (!s.alive[c]) return;
  s.alive[c] = false;
  s.out.push(c);
  for (let sq = 0; sq < N * N; sq++) if (s.board[sq]?.color === c) s.board[sq] = null;
  const text = `${NAMES[c]} ${why}`;
  s.events.push({ kind: 'out', text });
  s.log.push({ color: c, text, special: true });
}

function settle(s: State4, mover: P4) {
  // Hand the turn on, knocking out anyone who has no legal move when their turn comes.
  let next = nextAlive(s, mover);
  for (let guard = 0; guard < 4; guard++) {
    const alive = ORDER.filter((c) => s.alive[c]);
    if (alive.length <= 1) break;
    s.turn = next;
    if (allLegal4(s).length > 0) break;
    eliminate(s, next, inCheck4(s, next) ? 'was checkmated' : 'was stalemated');
    next = nextAlive(s, next);
  }
  const alive = ORDER.filter((c) => s.alive[c]);
  if (alive.length === 1) {
    s.result = { winner: alive[0], reason: `${NAMES[alive[0]]} is the last king standing` };
    return;
  }
  const left = s.board.filter(Boolean) as Piece4[];
  if (left.every((p) => p.kind === 'K')) {
    s.result = { winner: null, reason: 'Only kings remain' };
    return;
  }
  if (inCheck4(s, s.turn)) s.events.push({ kind: 'check', text: `${NAMES[s.turn]} is in check` });
}

export function applyMove4(state: State4, m: Move4): State4 {
  const s: State4 = structuredClone(state);
  s.events = [];
  s.eventSeq += 1;
  const p = s.board[m.from];
  if (!p || s.result) return state;
  const cap = s.board[m.to];
  let text = m.castle ? 'Castles' : `${p.kind === 'P' ? '' : p.kind}${sqName4(m.from)}${cap ? '×' : '–'}${sqName4(m.to)}`;
  if (cap) s.captured[p.color].push(cap);
  s.board[m.to] = p;
  s.board[m.from] = null;
  p.moved = true;
  if (m.castle) {
    const rook = s.board[m.castle.rookFrom]!;
    s.board[m.castle.rookTo] = rook;
    s.board[m.castle.rookFrom] = null;
    rook.moved = true;
  }
  if (m.promo && p.kind === 'P') {
    p.kind = 'Q';
    text += '=Q';
  }
  s.lastMove = { from: m.from, to: m.to };
  s.ply += 1;
  s.log.push({ color: p.color, text });
  if (cap?.kind === 'K') eliminate(s, cap.color, `lost their king to ${NAMES[p.color]}`);
  settle(s, p.color);
  return s;
}

export function resign4(state: State4, c: P4): State4 {
  if (state.result || !state.alive[c]) return state;
  const s: State4 = structuredClone(state);
  s.events = [];
  s.eventSeq += 1;
  eliminate(s, c, 'resigned');
  if (s.turn === c) settle(s, c);
  else {
    const alive = ORDER.filter((x) => s.alive[x]);
    if (alive.length === 1) s.result = { winner: alive[0], reason: `${NAMES[alive[0]]} is the last king standing` };
  }
  return s;
}

/** Validate a requested move against the legal list (used for remote players). */
export function tryMove4(s: State4, by: P4, from: number, to: number): State4 | null {
  if (s.turn !== by) return null;
  const m = legalMoves4(s, from).find((x) => x.to === to);
  return m ? applyMove4(s, m) : null;
}
