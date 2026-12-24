import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS,
  accuse,
  activateAgent,
  allLegalMoves,
  applyMove,
  createGame,
  dealSettings,
  legalMoves,
  sqAt,
} from './engine';
import type { GameState, Move, Settings } from './types';

const sq = (name: string) => sqAt(Number(name[1]) - 1, 'abcdefgh'.indexOf(name[0]));
const plain: Settings = { ...DEFAULT_SETTINGS, shrink: false, mines: false, sleeperAgent: false, secretQueen: false };

function play(s: GameState, from: string, to: string): GameState {
  const m = legalMoves(s, sq(from)).find((x: Move) => x.to === sq(to));
  if (!m) throw new Error(`illegal ${from}-${to}`);
  return applyMove(s, m);
}

describe('classic rules', () => {
  it('has 20 opening moves', () => {
    expect(allLegalMoves(createGame(plain)).length).toBe(20);
  });

  it("detects fool's mate", () => {
    let s = createGame(plain);
    s = play(s, 'f2', 'f3');
    s = play(s, 'e7', 'e5');
    s = play(s, 'g2', 'g4');
    s = play(s, 'd8', 'h4');
    expect(s.result?.winner).toBe('b');
    expect(s.result?.reason).toBe('Checkmate');
  });

  it('supports en passant and castling', () => {
    let s = createGame(plain);
    s = play(s, 'e2', 'e4');
    s = play(s, 'a7', 'a6');
    s = play(s, 'e4', 'e5');
    s = play(s, 'd7', 'd5');
    s = play(s, 'e5', 'd6');
    expect(s.board[sq('d5')]).toBeNull();
    s = play(s, 'a6', 'a5');
    s = play(s, 'g1', 'f3');
    s = play(s, 'a5', 'a4');
    s = play(s, 'f1', 'e2');
    s = play(s, 'a4', 'a3');
    s = play(s, 'e1', 'g1');
    expect(s.board[sq('g1')]?.kind).toBe('K');
    expect(s.board[sq('f1')]?.kind).toBe('R');
  });
});

describe('random start', () => {
  const random = { ...plain, randomStart: true };
  const rank = (s: GameState, r: number) => s.board.slice(r * 8, r * 8 + 8).map((p) => p?.kind).join('');

  it('deals a new, mirrored arrangement of the same pieces each game', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const s = createGame(dealSettings(random));
      const back = rank(s, 0);
      expect(back).not.toBe('RNBQKBNR');
      expect([...back].sort().join('')).toBe('BBKNNQRR');
      expect((back.indexOf('B') + back.lastIndexOf('B')) % 2).toBe(1);
      expect(rank(s, 7)).toBe(back);
      expect(rank(s, 1) + rank(s, 6)).toBe('P'.repeat(16));
      seen.add(back);
    }
    expect(seen.size).toBeGreaterThan(100);
  });

  it('leaves the classic start alone', () => {
    expect(rank(createGame(dealSettings(plain)), 0)).toBe('RNBQKBNR');
  });

  it('has no castling, even with king and rook on their usual squares', () => {
    const s = createGame({ ...random, backRank: ['N', 'R', 'B', 'Q', 'K', 'B', 'N', 'R'] });
    s.board[sq('f1')] = s.board[sq('g1')] = null;
    expect(legalMoves(s, sq('e1')).map((m) => m.to)).toEqual([sq('f1')]);
  });
});

describe('collapse', () => {
  it('removes the outer ring after N full moves', () => {
    let s = createGame({ ...plain, shrink: true, shrinkEvery: 2 });
    s = play(s, 'e2', 'e4');
    s = play(s, 'e7', 'e5');
    s = play(s, 'e1', 'e2');
    // Black's king is still on the edge — it falls.
    s = play(s, 'd7', 'd6');
    expect(s.lo).toBe(1);
    expect(s.result?.winner).toBe('w');
  });
});

describe('secret queen', () => {
  it('lets the chosen piece move like a queen and reveals it', () => {
    let s = createGame(
      { ...plain, secretQueen: true },
      {
        w: { secretQueenId: 'wP4', agentTargetId: null, mines: [] },
        b: { secretQueenId: null, agentTargetId: null, mines: [] },
      },
    );
    const moves = legalMoves(s, sq('e2'));
    // As a queen it can already slide up the file and capture on e7.
    expect(moves.find((m) => m.to === sq('e7'))?.secret).toBe(true);
    expect(moves.find((m) => m.to === sq('e4'))?.secret).toBe(false);
    s = play(s, 'e2', 'e4');
    s = play(s, 'a7', 'a6');
    const diag = legalMoves(s, sq('e4')).find((x) => x.to === sq('g6'));
    expect(diag?.secret).toBe(true);
    s = applyMove(s, diag!);
    expect(s.board[sq('g6')]?.kind).toBe('Q');
    expect(s.board[sq('g6')]?.revealed).toBe(true);
    expect(s.events.some((e) => e.kind === 'reveal')).toBe(true);
  });
});

describe('mines', () => {
  it('destroys an enemy piece that ends its move on one', () => {
    let s = createGame(
      { ...plain, mines: true },
      {
        w: { secretQueenId: null, agentTargetId: null, mines: [sq('e5')] },
        b: { secretQueenId: null, agentTargetId: null, mines: [] },
      },
    );
    s = play(s, 'a2', 'a3');
    s = play(s, 'e7', 'e5');
    expect(s.board[sq('e5')]).toBeNull();
    expect(s.mines.length).toBe(0);
    expect(s.captured.w.length).toBe(1);
  });
});

describe('sleeper agent + spy hunt', () => {
  const setup = {
    w: { secretQueenId: null, agentTargetId: 'bP0', mines: [] },
    b: { secretQueenId: null, agentTargetId: 'wP7', mines: [] },
  };
  const shuffle = (s: GameState, n: number) => {
    const w = [['g1', 'f3'], ['f3', 'g1']];
    const b = [['g8', 'f6'], ['f6', 'g8']];
    for (let i = 0; i < n; i++) {
      s = play(s, w[i % 2][0], w[i % 2][1]);
      s = play(s, b[i % 2][0], b[i % 2][1]);
    }
    return s;
  };

  it('is locked before move 10, then converts the pawn', () => {
    let s = createGame({ ...plain, sleeperAgent: true, spyHunt: true }, setup);
    expect(activateAgent(s).ok).toBe(false);
    s = shuffle(s, 9);
    const r = activateAgent(s);
    expect(r.ok).toBe(true);
    expect(r.state.board[sq('a7')]?.color).toBe('w');
    expect(r.state.turn).toBe('b');
  });

  it('a correct accusation silently busts the agent', () => {
    let s = createGame({ ...plain, sleeperAgent: true, spyHunt: true }, setup);
    s = play(s, 'e2', 'e4');
    const r = accuse(s, sq('a7'));
    expect(r.ok).toBe(true);
    s = shuffle(r.state, 8);
    s = play(s, 'g1', 'f3');
    // Now white to move? ensure it's white's turn for activation
    if (s.turn !== 'w') s = play(s, 'g8', 'f6');
    const act = activateAgent(s);
    expect(act.ok).toBe(false);
    expect(act.consumed).toBe(true);
    expect(act.state.board[sq('a7')]?.color).toBe('b');
  });
});
