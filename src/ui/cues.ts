import { fileOf } from '../engine/engine';
import type { GameState } from '../engine/types';
import { N, type State4 } from '../engine4/engine4';

/** A sound the game can make. Chosen here, played by sound.ts. */
export type Cue =
  | 'start'
  | 'move'
  | 'capture'
  | 'castle'
  | 'promote'
  | 'check'
  | 'boom'
  | 'collapse'
  | 'special'
  | 'out'
  | 'end';

const count = (rec: Record<string, unknown[]>) => Object.values(rec).reduce((n, list) => n + list.length, 0);

/** Sounds for going from one 2-player position to the next. `prev` is undefined when the game screen opens. */
export function cues2(prev: GameState | undefined, next: GameState): Cue[] {
  if (!prev || next.ply < prev.ply) return next.ply === 0 && !next.result ? ['start'] : [];
  const ended = !!next.result && !prev.result;
  if (next.ply === prev.ply && next.log.length === prev.log.length) return ended ? ['end'] : [];

  const has = (k: string) => next.events.some((e) => e.kind === k);
  const out: Cue[] = [];
  const lm = next.lastMove;
  if (has('mine')) out.push('boom');
  else if (lm) {
    const was = prev.board[lm.from];
    const now = next.board[lm.to];
    if (has('check')) out.push('check');
    else if (was?.kind === 'P' && now && now.kind !== 'P') out.push('promote');
    else if (now?.kind === 'K' && Math.abs(fileOf(lm.from) - fileOf(lm.to)) === 2) out.push('castle');
    else if (count(next.captured) > count(prev.captured)) out.push('capture');
    else out.push('move');
  } else if (has('check')) out.push('check');

  if (has('agent') || has('agent-failed') || has('reveal') || has('accuse') || has('disarm')) out.push('special');
  if (has('collapse')) out.push('collapse');
  if (ended) out.push('end');
  return out;
}

/** Sounds for going from one 4-player position to the next. */
export function cues4(prev: State4 | undefined, next: State4): Cue[] {
  if (!prev || next.ply < prev.ply) return next.ply === 0 && !next.result ? ['start'] : [];
  const ended = !!next.result && !prev.result;
  const wentOut = next.events.some((e) => e.kind === 'out') && next.eventSeq !== prev.eventSeq;
  const out: Cue[] = [];
  const lm = next.lastMove;
  if (next.ply !== prev.ply && lm) {
    const was = prev.board[lm.from];
    const now = next.board[lm.to];
    const jump = Math.abs(lm.from - lm.to);
    if (next.events.some((e) => e.kind === 'check')) out.push('check');
    else if (was?.kind === 'P' && now && now.kind !== 'P') out.push('promote');
    else if (now?.kind === 'K' && was?.kind === 'K' && (jump === 2 || jump === 2 * N)) out.push('castle');
    else if (count(next.captured) > count(prev.captured)) out.push('capture');
    else out.push('move');
  }
  if (ended) out.push('end');
  else if (wentOut) out.push('out');
  return out;
}
