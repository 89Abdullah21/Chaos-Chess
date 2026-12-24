import { other } from './engine';
import type { Color, GameState } from './types';

/**
 * The game as `viewer` is allowed to know it: the opponent's mines, unrevealed
 * secret queen, planted agent and spy-hunt result are stripped, and a bust of
 * the viewer's own agent stays hidden until they try to wake it.
 * Used for online play (sent to the remote player) and for the computer's search.
 */
export function viewFor(s: GameState, viewer: Color): GameState {
  const v: GameState = structuredClone(s);
  const opp = other(viewer);
  if (!v.result) {
    v.mines = v.mines.filter((m) => m.owner === viewer);
    for (const p of v.board) {
      if (p && p.color === opp && p.secretQueen && !p.revealed) p.secretQueen = false;
    }
    // A secret queen that fell off the board stays secret.
    for (const p of v.voided) if (p.color === opp && p.secretQueen && !p.revealed) p.secretQueen = false;
    v.agents[opp] = { targetId: null, status: 'hidden' };
    v.secretQueenIds[opp] = null;
    if (v.agents[viewer].status === 'busted' && !v.agents[viewer].known) v.agents[viewer].status = 'hidden';
    if (v.accused[opp]) v.accused[opp] = { pieceId: '', correct: false };
    // Which pawn the opponent interrogated would tell the viewer whether their agent was caught.
    if (v.turn === viewer) for (const e of v.events) if (e.kind === 'accuse') delete e.sq;
  }
  return v;
}
