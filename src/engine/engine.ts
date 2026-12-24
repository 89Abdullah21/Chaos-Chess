import type {
  Color,
  GameEvent,
  GameState,
  Kind,
  Move,
  Piece,
  PromoKind,
  Settings,
  SetupChoice,
} from './types';

/* ------------------------------------------------------------------ */
/* Basics                                                              */
/* ------------------------------------------------------------------ */

export const DEFAULT_SETTINGS: Settings = {
  shrink: true,
  shrinkEvery: 10,
  secretQueen: true,
  sleeperAgent: true,
  spyHunt: true,
  mines: true,
  minesPerPlayer: 2,
  randomStart: false,
};

/** The sleeper agent can be woken from this full move onward. */
export const AGENT_UNLOCK_MOVE = 10;

export const other = (c: Color): Color => (c === 'w' ? 'b' : 'w');
export const rankOf = (sq: number) => sq >> 3;
export const fileOf = (sq: number) => sq & 7;
export const sqAt = (r: number, f: number) => r * 8 + f;
export const sqName = (sq: number) => 'abcdefgh'[fileOf(sq)] + (rankOf(sq) + 1);
export const colorName = (c: Color) => (c === 'w' ? 'White' : 'Black');
export const fullMove = (s: GameState) => Math.floor(s.ply / 2) + 1;

const KNIGHT = [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]];
const ROOK_DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const BISHOP_DIRS = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
const ALL_DIRS = [...ROOK_DIRS, ...BISHOP_DIRS];

const BACK_RANK: Kind[] = ['R', 'N', 'B', 'Q', 'K', 'B', 'N', 'R'];

export function inBounds(s: { lo: number; hi: number }, r: number, f: number) {
  return r >= s.lo && r <= s.hi && f >= s.lo && f <= s.hi;
}
export const sqInBounds = (s: { lo: number; hi: number }, sq: number) =>
  inBounds(s, rankOf(sq), fileOf(sq));

/** Ranks (0-based) where a player may hide mines: the empty middle rows on the opponent's half. */
export const mineRanks = (c: Color): number[] => (c === 'w' ? [4, 5] : [2, 3]);

function clone(s: GameState): GameState {
  return structuredClone(s);
}

/* ------------------------------------------------------------------ */
/* Setup                                                               */
/* ------------------------------------------------------------------ */

/** A shuffled back rank: never the classic one, and with the bishops on opposite colours. */
export function randomBackRank(): Kind[] {
  for (;;) {
    const rank = [...BACK_RANK];
    for (let i = rank.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [rank[i], rank[j]] = [rank[j], rank[i]];
    }
    const oppositeBishops = (rank.indexOf('B') + rank.lastIndexOf('B')) % 2 === 1;
    if (oppositeBishops && rank.some((k, f) => k !== BACK_RANK[f])) return rank;
  }
}

/** Settings for one new game. A random start gets a fresh arrangement each time. */
export function dealSettings(settings: Settings): Settings {
  return { ...settings, backRank: settings.randomStart ? randomBackRank() : undefined };
}

/** The starting position. Both sides mirror each other, so a random start is fair. */
export function initialBoard(settings?: Settings): (Piece | null)[] {
  const backRank = settings?.backRank ?? BACK_RANK;
  const board: (Piece | null)[] = Array(64).fill(null);
  const mk = (color: Color, kind: Kind, f: number): Piece => ({
    id: `${color}${kind}${f}`,
    color,
    kind,
    wasPawn: kind === 'P',
    secretQueen: false,
    revealed: false,
    moved: false,
  });
  for (let f = 0; f < 8; f++) {
    board[sqAt(0, f)] = mk('w', backRank[f], f);
    board[sqAt(1, f)] = mk('w', 'P', f);
    board[sqAt(6, f)] = mk('b', 'P', f);
    board[sqAt(7, f)] = mk('b', backRank[f], f);
  }
  return board;
}

export function createGame(
  settings: Settings,
  setup: Record<Color, SetupChoice> = {
    w: { secretQueenId: null, agentTargetId: null, mines: [] },
    b: { secretQueenId: null, agentTargetId: null, mines: [] },
  },
): GameState {
  const board = initialBoard(settings);
  const s: GameState = {
    settings,
    board,
    turn: 'w',
    ply: 0,
    lo: 0,
    hi: 7,
    ep: null,
    mines: [],
    agents: {
      w: { targetId: null, status: 'hidden' },
      b: { targetId: null, status: 'hidden' },
    },
    accused: { w: null, b: null },
    captured: { w: [], b: [] },
    voided: [],
    lastMove: null,
    log: [],
    events: [],
    eventSeq: 0,
    result: null,
    secretQueenIds: { w: null, b: null },
  };
  for (const c of ['w', 'b'] as Color[]) {
    const ch = setup[c];
    if (settings.secretQueen && ch.secretQueenId) {
      const p = board.find((x) => x?.id === ch.secretQueenId);
      if (p && p.color === c && p.kind !== 'K' && p.kind !== 'Q') {
        p.secretQueen = true;
        s.secretQueenIds[c] = p.id;
      }
    }
    if (settings.sleeperAgent && ch.agentTargetId) {
      const p = board.find((x) => x?.id === ch.agentTargetId);
      if (p && p.color === other(c) && p.kind === 'P') s.agents[c].targetId = p.id;
    }
    if (settings.mines) {
      for (const sq of [...new Set(ch.mines)].slice(0, settings.minesPerPlayer)) {
        if (Number.isInteger(sq) && mineRanks(c).includes(rankOf(sq)) && !board[sq]) s.mines.push({ sq, owner: c });
      }
    }
  }
  return s;
}

/* ------------------------------------------------------------------ */
/* Attacks (public knowledge only — hidden queen powers are invisible)  */
/* ------------------------------------------------------------------ */

export function isAttacked(s: GameState, board: (Piece | null)[], sq: number, by: Color): boolean {
  const r = rankOf(sq);
  const f = fileOf(sq);
  // Pawns
  const pr = by === 'w' ? r - 1 : r + 1;
  for (const df of [-1, 1]) {
    if (inBounds(s, pr, f + df)) {
      const p = board[sqAt(pr, f + df)];
      if (p && p.color === by && p.kind === 'P') return true;
    }
  }
  // Knights
  for (const [dr, df] of KNIGHT) {
    if (!inBounds(s, r + dr, f + df)) continue;
    const p = board[sqAt(r + dr, f + df)];
    if (p && p.color === by && p.kind === 'N') return true;
  }
  // King
  for (const [dr, df] of ALL_DIRS) {
    if (!inBounds(s, r + dr, f + df)) continue;
    const p = board[sqAt(r + dr, f + df)];
    if (p && p.color === by && p.kind === 'K') return true;
  }
  // Sliders
  for (const [dr, df] of ALL_DIRS) {
    const diag = dr !== 0 && df !== 0;
    let rr = r + dr;
    let ff = f + df;
    while (inBounds(s, rr, ff)) {
      const p = board[sqAt(rr, ff)];
      if (p) {
        if (p.color === by && (p.kind === 'Q' || (diag ? p.kind === 'B' : p.kind === 'R'))) return true;
        break;
      }
      rr += dr;
      ff += df;
    }
  }
  return false;
}

export function kingSquare(board: (Piece | null)[], c: Color): number {
  return board.findIndex((p) => p?.color === c && p.kind === 'K');
}

export function inCheck(s: GameState, c: Color = s.turn): boolean {
  const k = kingSquare(s.board, c);
  return k >= 0 && isAttacked(s, s.board, k, other(c));
}

/* ------------------------------------------------------------------ */
/* Move generation                                                     */
/* ------------------------------------------------------------------ */

function slide(s: GameState, from: number, dirs: number[][], color: Color, out: Move[], secret: boolean) {
  const r = rankOf(from);
  const f = fileOf(from);
  for (const [dr, df] of dirs) {
    let rr = r + dr;
    let ff = f + df;
    while (inBounds(s, rr, ff)) {
      const to = sqAt(rr, ff);
      const p = s.board[to];
      if (p && p.color === color) break;
      out.push({ from, to, flag: 'normal', secret });
      if (p) break;
      rr += dr;
      ff += df;
    }
  }
}

function steps(s: GameState, from: number, deltas: number[][], color: Color, out: Move[]) {
  const r = rankOf(from);
  const f = fileOf(from);
  for (const [dr, df] of deltas) {
    if (!inBounds(s, r + dr, f + df)) continue;
    const to = sqAt(r + dr, f + df);
    const p = s.board[to];
    if (!p || p.color !== color) out.push({ from, to, flag: 'normal', secret: false });
  }
}

export const promoRank = (s: GameState, c: Color) => (c === 'w' ? s.hi : s.lo);

function baseMoves(s: GameState, from: number, kind: Kind, color: Color, moved: boolean): Move[] {
  const out: Move[] = [];
  const r = rankOf(from);
  const f = fileOf(from);
  switch (kind) {
    case 'N':
      steps(s, from, KNIGHT, color, out);
      break;
    case 'B':
      slide(s, from, BISHOP_DIRS, color, out, false);
      break;
    case 'R':
      slide(s, from, ROOK_DIRS, color, out, false);
      break;
    case 'Q':
      slide(s, from, ALL_DIRS, color, out, false);
      break;
    case 'K': {
      steps(s, from, ALL_DIRS, color, out);
      const home = color === 'w' ? 0 : 7;
      // There is no castling from a random start.
      if (!s.settings.randomStart && !moved && r === home && f === 4 && !inCheck(s, color)) {
        const enemy = other(color);
        const rookOk = (rf: number) => {
          if (!inBounds(s, home, rf)) return false;
          const p = s.board[sqAt(home, rf)];
          return !!p && p.color === color && p.kind === 'R' && !p.moved;
        };
        const free = (fs: number[]) => fs.every((x) => inBounds(s, home, x) && !s.board[sqAt(home, x)]);
        const safe = (fs: number[]) => fs.every((x) => !isAttacked(s, s.board, sqAt(home, x), enemy));
        if (rookOk(7) && free([5, 6]) && safe([5, 6]))
          out.push({ from, to: sqAt(home, 6), flag: 'castleK', secret: false });
        if (rookOk(0) && free([1, 2, 3]) && safe([2, 3]))
          out.push({ from, to: sqAt(home, 2), flag: 'castleQ', secret: false });
      }
      break;
    }
    case 'P': {
      const dir = color === 'w' ? 1 : -1;
      const startRank = color === 'w' ? 1 : 6;
      const pr = promoRank(s, color);
      const r1 = r + dir;
      if (inBounds(s, r1, f) && !s.board[sqAt(r1, f)]) {
        out.push({ from, to: sqAt(r1, f), flag: r1 === pr ? 'promo' : 'normal', secret: false });
        const r2 = r + 2 * dir;
        if (!moved && r === startRank && inBounds(s, r2, f) && !s.board[sqAt(r2, f)] && r1 !== pr)
          out.push({ from, to: sqAt(r2, f), flag: 'double', secret: false });
      }
      for (const df of [-1, 1]) {
        if (!inBounds(s, r1, f + df)) continue;
        const to = sqAt(r1, f + df);
        const p = s.board[to];
        if (p && p.color !== color) out.push({ from, to, flag: r1 === pr ? 'promo' : 'normal', secret: false });
        else if (!p && s.ep === to) {
          const victim = s.board[sqAt(r, f + df)];
          if (victim && victim.color !== color && victim.kind === 'P')
            out.push({ from, to, flag: 'ep', secret: false });
        }
      }
      break;
    }
  }
  return out;
}

/** Moves for the piece on `from`, ignoring whether they expose the king. */
export function pseudoMoves(s: GameState, from: number, withSecret: boolean): Move[] {
  const p = s.board[from];
  if (!p) return [];
  const moves = baseMoves(s, from, p.kind, p.color, p.moved);
  if (withSecret && p.secretQueen && !p.revealed && p.kind !== 'Q') {
    const q: Move[] = [];
    slide(s, from, ALL_DIRS, p.color, q, true);
    const seen = new Set(moves.map((m) => m.to));
    for (const m of q) if (!seen.has(m.to)) moves.push(m);
  }
  return moves;
}

function simulate(s: GameState, m: Move): (Piece | null)[] {
  const b = s.board.slice();
  const p = b[m.from]!;
  if (m.flag === 'ep') b[sqAt(rankOf(m.from), fileOf(m.to))] = null;
  b[m.to] = p;
  b[m.from] = null;
  if (m.flag === 'castleK' || m.flag === 'castleQ') {
    const r = rankOf(m.from);
    const [rf, rt] = m.flag === 'castleK' ? [7, 5] : [0, 3];
    b[sqAt(r, rt)] = b[sqAt(r, rf)];
    b[sqAt(r, rf)] = null;
  }
  return b;
}

function isLegal(s: GameState, m: Move): boolean {
  const target = s.board[m.to];
  const mover = s.board[m.from]!;
  // Taking the enemy king ends the game on the spot.
  if (target && target.kind === 'K' && target.color !== mover.color) return true;
  const b = simulate(s, m);
  const k = kingSquare(b, mover.color);
  return k < 0 || !isAttacked(s, b, k, other(mover.color));
}

/** Legal moves for the side to move from `from`. Secret queen moves are included when `withSecret`. */
export function legalMoves(s: GameState, from: number, withSecret = true): Move[] {
  const p = s.board[from];
  if (!p || p.color !== s.turn || s.result) return [];
  return pseudoMoves(s, from, withSecret).filter((m) => isLegal(s, m));
}

export function allLegalMoves(s: GameState, withSecret = true): Move[] {
  const out: Move[] = [];
  for (let sq = 0; sq < 64; sq++) {
    if (s.board[sq]?.color === s.turn) out.push(...legalMoves(s, sq, withSecret));
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Turn flow                                                           */
/* ------------------------------------------------------------------ */

function emit(s: GameState, e: GameEvent) {
  s.events.push(e);
}

function log(s: GameState, color: Color, text: string, special = false) {
  s.log.push({ ply: s.ply, color, text, special });
}

/** Plies until the next collapse, or null when the board won't shrink again. */
export function pliesToCollapse(s: GameState): number | null {
  if (!s.settings.shrink || s.hi - s.lo + 1 <= 4) return null;
  const period = s.settings.shrinkEvery * 2;
  const next = (Math.floor(s.ply / period) + 1) * period;
  return next - s.ply;
}

/** True when the outer ring is about to collapse (within 2 full moves). */
export function collapseWarning(s: GameState): boolean {
  const n = pliesToCollapse(s);
  return n !== null && n <= 4;
}

export const isEdge = (s: GameState, sq: number) => {
  const r = rankOf(sq);
  const f = fileOf(sq);
  return sqInBounds(s, sq) && (r === s.lo || r === s.hi || f === s.lo || f === s.hi);
};

function collapse(s: GameState) {
  s.lo += 1;
  s.hi -= 1;
  let lost = 0;
  const kingLost: Record<Color, boolean> = { w: false, b: false };
  for (let sq = 0; sq < 64; sq++) {
    const p = s.board[sq];
    if (p && !sqInBounds(s, sq)) {
      s.voided.push(p);
      s.board[sq] = null;
      lost++;
      if (p.kind === 'K') kingLost[p.color] = true;
    }
  }
  s.mines = s.mines.filter((m) => sqInBounds(s, m.sq));
  if (s.ep !== null && !sqInBounds(s, s.ep)) s.ep = null;
  const size = s.hi - s.lo + 1;
  const text = `The board collapsed to ${size}×${size}` + (lost ? ` — ${lost} piece${lost > 1 ? 's' : ''} fell` : '');
  emit(s, { kind: 'collapse', text });
  log(s, s.turn, text, true);
  // A pawn left standing on the new last rank could never move again: it promotes.
  for (let sq = 0; sq < 64; sq++) {
    const p = s.board[sq];
    if (p && p.kind === 'P' && rankOf(sq) === promoRank(s, p.color)) {
      p.kind = 'Q';
      if (p.secretQueen) p.revealed = true;
      log(s, p.color, `Pawn on ${sqName(sq)} promoted as the board closed in`, true);
    }
  }
  if (kingLost.w && kingLost.b) s.result = { winner: null, reason: 'Both kings fell into the void' };
  else if (kingLost.w) s.result = { winner: 'b', reason: "White's king fell into the void" };
  else if (kingLost.b) s.result = { winner: 'w', reason: "Black's king fell into the void" };
}

function agentCanSave(s: GameState): boolean {
  // Would waking a (truly available) agent get the side to move out of trouble?
  const c = s.turn;
  const a = s.agents[c];
  if (!s.settings.sleeperAgent || a.status !== 'hidden' || !a.targetId) return false;
  if (fullMove(s) < AGENT_UNLOCK_MOVE) return false;
  const sq = s.board.findIndex((p) => p?.id === a.targetId);
  if (sq < 0 || s.board[sq]!.color === c) return false;
  const b = s.board.slice();
  b[sq] = { ...b[sq]!, color: c };
  const k = kingSquare(b, c);
  return k < 0 || !isAttacked(s, b, k, other(c));
}

function finishTurn(s: GameState) {
  const mover = s.turn;
  s.ply += 1;
  s.turn = other(mover);
  if (s.result) return;

  if (s.settings.shrink && s.hi - s.lo + 1 > 4 && s.ply % (s.settings.shrinkEvery * 2) === 0) {
    collapse(s);
    if (s.result) return;
  }

  const pieces = s.board.filter(Boolean) as Piece[];
  if (pieces.every((p) => p.kind === 'K')) {
    s.result = { winner: null, reason: 'Only the kings remain' };
    return;
  }

  const check = inCheck(s);
  const hasMove = allLegalMoves(s, true).length > 0 || agentCanSave(s);
  if (!hasMove) {
    if (check) {
      s.result = { winner: mover, reason: 'Checkmate' };
      markLast(s, '#');
    } else {
      s.result = { winner: null, reason: 'Stalemate' };
    }
    return;
  }
  if (check) {
    markLast(s, '+');
    emit(s, { kind: 'check', text: `${colorName(s.turn)} is in check`, sq: kingSquare(s.board, s.turn) });
  }
}

function markLast(s: GameState, suffix: string) {
  for (let i = s.log.length - 1; i >= 0; i--) {
    if (!s.log[i].special) {
      s.log[i].text += suffix;
      return;
    }
  }
}

function startAction(state: GameState): GameState {
  const s = clone(state);
  s.events = [];
  s.eventSeq += 1;
  return s;
}

/** Trigger an enemy mine under the piece standing on `sq`, if any. */
function triggerMine(s: GameState, sq: number) {
  const p = s.board[sq];
  if (!p) return;
  const i = s.mines.findIndex((m) => m.sq === sq && m.owner !== p.color);
  if (i < 0) return;
  const mine = s.mines[i];
  s.mines.splice(i, 1);
  if (p.kind === 'K') {
    emit(s, { kind: 'disarm', text: `The king disarmed a mine on ${sqName(sq)}`, sq });
    log(s, p.color, `King disarmed a mine on ${sqName(sq)}`, true);
    return;
  }
  s.board[sq] = null;
  s.captured[mine.owner].push(p);
  const extra = p.secretQueen && !p.revealed ? ' — it was the secret queen!' : '';
  emit(s, { kind: 'mine', text: `Mine on ${sqName(sq)}! ${pieceName(p.kind)} destroyed${extra}`, sq });
  log(s, mine.owner, `Mine exploded on ${sqName(sq)}${extra ? ' (secret queen)' : ''}`, true);
}

export const pieceName = (k: Kind) =>
  ({ K: 'King', Q: 'Queen', R: 'Rook', B: 'Bishop', N: 'Knight', P: 'Pawn' })[k];

export function applyMove(state: GameState, move: Move, promo: PromoKind = 'Q'): GameState {
  const s = startAction(state);
  const p = s.board[move.from];
  if (!p || s.result) return state;
  const color = p.color;
  const letter = p.kind === 'P' ? '' : p.kind;

  let capSq = move.to;
  if (move.flag === 'ep') capSq = sqAt(rankOf(move.from), fileOf(move.to));
  const captured = s.board[capSq];

  let text: string;
  if (move.flag === 'castleK') text = 'O-O';
  else if (move.flag === 'castleQ') text = 'O-O-O';
  else text = `${letter}${sqName(move.from)}${captured ? '×' : '–'}${sqName(move.to)}`;

  if (captured) {
    s.board[capSq] = null;
    s.captured[color].push(captured);
    if (captured.secretQueen && !captured.revealed) {
      emit(s, { kind: 'secret-captured', text: `That ${pieceName(captured.kind).toLowerCase()} was ${colorName(captured.color)}'s secret queen!`, sq: capSq });
    }
    if (captured.kind === 'K') {
      s.result = { winner: color, reason: 'The king was captured' };
    }
  }

  s.board[move.to] = p;
  s.board[move.from] = null;
  p.moved = true;

  if (move.flag === 'castleK' || move.flag === 'castleQ') {
    const r = rankOf(move.from);
    const [rf, rt] = move.flag === 'castleK' ? [7, 5] : [0, 3];
    const rook = s.board[sqAt(r, rf)]!;
    s.board[sqAt(r, rt)] = rook;
    s.board[sqAt(r, rf)] = null;
    rook.moved = true;
  }

  if (move.secret) {
    p.kind = 'Q';
    p.revealed = true;
    text += ' ★';
    emit(s, { kind: 'reveal', text: `${colorName(color)} revealed a secret queen!`, sq: move.to });
  } else if (move.flag === 'promo') {
    p.kind = promo;
    if (promo === 'Q' && p.secretQueen) p.revealed = true;
    text += `=${promo}`;
  }

  s.ep = move.flag === 'double' ? (move.from + move.to) / 2 : null;
  s.lastMove = { from: move.from, to: move.to };
  log(s, color, text);

  if (!s.result) {
    triggerMine(s, move.to);
    if (move.flag === 'castleK' || move.flag === 'castleQ') {
      triggerMine(s, sqAt(rankOf(move.from), move.flag === 'castleK' ? 5 : 3));
    }
  }

  finishTurn(s);
  return s;
}

/* ------------------------------------------------------------------ */
/* Sleeper agent                                                       */
/* ------------------------------------------------------------------ */

export type AgentAvailability = 'off' | 'locked' | 'ready' | 'used';

/** What the side to move can see about their own agent (never reveals a bust). */
export function agentAvailability(s: GameState, c: Color = s.turn): AgentAvailability {
  if (!s.settings.sleeperAgent || !s.agents[c].targetId) return 'off';
  if (s.agents[c].status === 'active' || s.agents[c].known) return 'used';
  if (fullMove(s) < AGENT_UNLOCK_MOVE) return 'locked';
  return 'ready';
}

export interface ActionResult {
  state: GameState;
  ok: boolean;
  message: string;
  consumed: boolean;
}

export function activateAgent(state: GameState): ActionResult {
  const c = state.turn;
  const a = state.agents[c];
  const avail = agentAvailability(state, c);
  if (state.result || avail !== 'ready') {
    return { state, ok: false, consumed: false, message: 'Your agent cannot be activated yet.' };
  }
  const sq = state.board.findIndex((p) => p?.id === a.targetId);
  if (sq < 0) {
    return { state, ok: false, consumed: false, message: 'Your agent is no longer on the board.' };
  }
  // Would the conversion leave your own king in check? (Uses public info only.)
  const b = state.board.slice();
  b[sq] = { ...b[sq]!, color: c };
  const k = kingSquare(b, c);
  if (k >= 0 && isAttacked(state, b, k, other(c))) {
    return { state, ok: false, consumed: false, message: 'Activating now would leave your king in check.' };
  }

  const s = startAction(state);
  if (a.status === 'busted') {
    const wasInCheck = inCheck(s, c);
    s.agents[c].known = true;
    emit(s, { kind: 'agent-failed', text: `${colorName(c)}'s agent was compromised — the spy hunt had found them.`, sq });
    log(s, c, 'Agent activation failed — compromised', true);
    if (wasInCheck) {
      return { state: s, ok: false, consumed: false, message: 'Your agent was compromised! The spy hunt found them.' };
    }
    finishTurn(s);
    return { state: s, ok: false, consumed: true, message: 'Your agent was compromised! The spy hunt found them.' };
  }

  const p = s.board[sq]!;
  p.color = c;
  p.moved = true;
  s.agents[c].status = 'active';
  if (p.secretQueen) {
    p.secretQueen = false;
    emit(s, { kind: 'defect', text: `The agent was also ${colorName(other(c))}'s secret queen — that power is lost!`, sq });
  }
  if (p.kind === 'P' && rankOf(sq) === promoRank(s, c)) p.kind = 'Q';
  s.ep = null;
  s.lastMove = null;
  emit(s, { kind: 'agent', text: `Sleeper agent activated on ${sqName(sq)}!`, sq });
  log(s, c, `Sleeper agent woke on ${sqName(sq)}`, true);
  finishTurn(s);
  return { state: s, ok: true, consumed: true, message: `Your agent on ${sqName(sq)} switched sides.` };
}

/* ------------------------------------------------------------------ */
/* Spy hunt                                                            */
/* ------------------------------------------------------------------ */

export function canAccuse(s: GameState, c: Color = s.turn): boolean {
  return (
    !s.result &&
    s.settings.sleeperAgent &&
    s.settings.spyHunt &&
    !s.accused[c] &&
    s.turn === c &&
    !inCheck(s, c)
  );
}

export function accusablePieces(s: GameState, c: Color = s.turn): number[] {
  const out: number[] = [];
  s.board.forEach((p, sq) => {
    if (p && p.color === c && p.wasPawn) out.push(sq);
  });
  return out;
}

export function accuse(state: GameState, sq: number): ActionResult {
  const c = state.turn;
  const target = state.board[sq];
  if (!canAccuse(state, c) || !target || target.color !== c || !target.wasPawn) {
    return { state, ok: false, consumed: false, message: 'You cannot accuse that piece.' };
  }
  const s = startAction(state);
  const opp = s.agents[other(c)];
  const correct = opp.targetId === target.id && opp.status === 'hidden';
  if (correct) opp.status = 'busted';
  s.accused[c] = { pieceId: target.id, correct };
  emit(s, { kind: 'accuse', text: `${colorName(c)} ran a spy hunt`, sq });
  log(s, c, 'Spy hunt — a pawn was interrogated', true);
  s.lastMove = null;
  finishTurn(s);
  return {
    state: s,
    ok: correct,
    consumed: true,
    message: correct
      ? `You caught the spy on ${sqName(sq)}. Their agent is neutralized — and they don't know it.`
      : `The pawn on ${sqName(sq)} is loyal. The real spy is still out there.`,
  };
}

/* ------------------------------------------------------------------ */
/* Misc                                                                */
/* ------------------------------------------------------------------ */

export function resign(state: GameState, c: Color): GameState {
  const s = startAction(state);
  s.result = { winner: other(c), reason: `${colorName(c)} resigned` };
  return s;
}

export function agreeDraw(state: GameState): GameState {
  const s = startAction(state);
  s.result = { winner: null, reason: 'Draw by agreement' };
  return s;
}
