import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, applyMove, createGame, legalMoves, resign } from '../engine/engine';
import type { GameState } from '../engine/types';
import { allLegal4, applyMove4, createGame4 } from '../engine4/engine4';
import { cues2, cues4 } from './cues';

const plain = { ...DEFAULT_SETTINGS, shrink: false, secretQueen: false, sleeperAgent: false, spyHunt: false, mines: false, randomStart: false };
const sq = (n: string) => (Number(n[1]) - 1) * 8 + (n.charCodeAt(0) - 97);

function line(moves: string[]): { prev: GameState; next: GameState } {
  let prev = createGame(plain);
  let next = prev;
  for (const m of moves) {
    prev = next;
    const from = sq(m.slice(0, 2));
    const to = sq(m.slice(2, 4));
    const mv = legalMoves(prev, from).find((x) => x.to === to);
    if (!mv) throw new Error(`illegal ${m}`);
    next = applyMove(prev, mv, 'Q');
  }
  return { prev, next };
}

describe('2-player sound cues', () => {
  it('announces the start of a game, once', () => {
    const g = createGame(plain);
    expect(cues2(undefined, g)).toEqual(['start']);
    expect(cues2(g, g)).toEqual([]);
  });

  it('tells a quiet move from a capture', () => {
    const quiet = line(['e2e4']);
    expect(cues2(quiet.prev, quiet.next)).toEqual(['move']);
    const take = line(['e2e4', 'd7d5', 'e4d5']);
    expect(cues2(take.prev, take.next)).toEqual(['capture']);
  });

  it('plays check instead of the plain move, and castling', () => {
    const check = line(['e2e4', 'f7f6', 'd1h5']);
    expect(cues2(check.prev, check.next)).toEqual(['check']);
    const castle = line(['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'f8c5', 'e1g1']);
    expect(cues2(castle.prev, castle.next)).toEqual(['castle']);
  });

  it('ends with the game-over sound', () => {
    const g = line(['e2e4']).next;
    const done = resign(g, 'b');
    expect(cues2(g, done)).toContain('end');
  });
});

describe('4-player sound cues', () => {
  it('plays a move for each turn', () => {
    const g = createGame4();
    expect(cues4(undefined, g)).toEqual(['start']);
    const next = applyMove4(g, allLegal4(g)[0]);
    expect(cues4(g, next)).toEqual(['move']);
  });
});
