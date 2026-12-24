import {
  accuse,
  activateAgent,
  agreeDraw,
  applyMove,
  legalMoves,
  other,
  resign,
} from './engine';
import type { Color, GameState, Move, PromoKind } from './types';
import { isAction } from './validate';

/** Everything a player can do. Online, these are what travels over the wire. */
export type Action =
  | { t: 'move'; move: Move; promo?: PromoKind }
  | { t: 'agent' }
  | { t: 'accuse'; sq: number }
  | { t: 'resign' }
  | { t: 'draw' };

export interface PrivateMessage {
  title: string;
  body: string;
  tone: 'secret' | 'danger' | 'success';
}

export interface Outcome {
  state: GameState;
  /** Shown only to the player who acted. */
  private?: PrivateMessage;
  /** A short inline hint for the acting player (nothing happened). */
  notice?: string;
}

/** Validate and apply an action by `by`. Never trusts the move object it is given. */
export function reduce(state: GameState, by: Color, a: Action): Outcome {
  if (state.result || !isAction(a)) return { state };
  if (a.t === 'resign') return { state: resign(state, by) };
  if (a.t === 'draw') return { state: agreeDraw(state) };
  if (state.turn !== by) return { state, notice: 'It is not your turn.' };

  switch (a.t) {
    case 'move': {
      const legal = legalMoves(state, a.move.from, true).find(
        (m) => m.to === a.move.to && m.secret === a.move.secret,
      ) ?? legalMoves(state, a.move.from, true).find((m) => m.to === a.move.to);
      if (!legal) return { state, notice: 'That move is not allowed.' };
      const promo = a.promo && ['Q', 'R', 'B', 'N'].includes(a.promo) ? a.promo : 'Q';
      return { state: applyMove(state, legal, promo) };
    }
    case 'agent': {
      const r = activateAgent(state);
      if (r.state === state) return { state, notice: r.message };
      if (!r.ok) return { state: r.state, private: { title: 'Agent compromised', body: r.message, tone: 'danger' } };
      return { state: r.state };
    }
    case 'accuse': {
      const r = accuse(state, a.sq);
      if (!r.consumed) return { state, notice: r.message };
      return {
        state: r.state,
        private: { title: r.ok ? 'Spy caught' : 'Not the spy', body: r.message, tone: r.ok ? 'success' : 'secret' },
      };
    }
  }
}

export { other };
