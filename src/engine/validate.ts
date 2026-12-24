import { DEFAULT_SETTINGS } from './engine';
import type { GameState, Kind, Settings } from './types';
import type { Action } from './actions';

/**
 * Everything that arrives from outside this tab (another player, saved
 * settings) is checked here before the game uses it.
 */

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null;

const SHRINK_CHOICES = [6, 8, 10, 12];
const CLASSIC = 'BBKNNQRR';

/** Settings with every field present and in range, whatever was passed in. */
export function cleanSettings(raw: unknown): Settings {
  const r = isObj(raw) ? raw : {};
  const bool = (k: keyof Settings) => (typeof r[k] === 'boolean' ? (r[k] as boolean) : (DEFAULT_SETTINGS[k] as boolean));
  const mines = Number(r.minesPerPlayer);
  const rank = r.backRank;
  const backRank =
    Array.isArray(rank) && rank.length === 8 && rank.every((k) => typeof k === 'string') && [...rank].sort().join('') === CLASSIC
      ? (rank as Kind[])
      : undefined;
  return {
    shrink: bool('shrink'),
    shrinkEvery: SHRINK_CHOICES.includes(r.shrinkEvery as number) ? (r.shrinkEvery as number) : DEFAULT_SETTINGS.shrinkEvery,
    secretQueen: bool('secretQueen'),
    sleeperAgent: bool('sleeperAgent'),
    spyHunt: bool('spyHunt'),
    mines: bool('mines'),
    minesPerPlayer: Number.isInteger(mines) && mines >= 1 && mines <= 4 ? mines : DEFAULT_SETTINGS.minesPerPlayer,
    randomStart: bool('randomStart') && (backRank !== undefined || !('backRank' in r)),
    ...(backRank ? { backRank } : {}),
  };
}

/** Is this something `reduce` can safely look at? */
export function isAction(a: unknown): a is Action {
  if (!isObj(a)) return false;
  switch (a.t) {
    case 'agent':
    case 'resign':
    case 'draw':
      return true;
    case 'accuse':
      return Number.isInteger(a.sq);
    case 'move':
      return isObj(a.move) && Number.isInteger(a.move.from) && Number.isInteger(a.move.to);
    default:
      return false;
  }
}

/** A rough shape check of a game sent by the host, enough for the screen to draw it safely. */
export function isGameState(s: unknown): s is GameState {
  if (!isObj(s)) return false;
  const colors = (x: unknown) => isObj(x) && 'w' in x && 'b' in x;
  return (
    Array.isArray(s.board) &&
    s.board.length === 64 &&
    s.board.every((p) => p === null || (isObj(p) && typeof p.id === 'string' && (p.color === 'w' || p.color === 'b') && typeof p.kind === 'string' && 'KQRBNP'.includes(p.kind) && p.kind.length === 1)) &&
    (s.turn === 'w' || s.turn === 'b') &&
    Number.isInteger(s.ply) &&
    Number.isInteger(s.lo) &&
    Number.isInteger(s.hi) &&
    isObj(s.settings) &&
    Array.isArray(s.mines) &&
    Array.isArray(s.log) &&
    Array.isArray(s.events) &&
    Array.isArray(s.voided) &&
    colors(s.agents) &&
    isObj((s.agents as Record<string, unknown>).w) &&
    isObj((s.agents as Record<string, unknown>).b) &&
    colors(s.accused) &&
    colors(s.secretQueenIds) &&
    colors(s.captured) &&
    Array.isArray((s.captured as Record<string, unknown>).w) &&
    Array.isArray((s.captured as Record<string, unknown>).b) &&
    (s.result === null || isObj(s.result))
  );
}
