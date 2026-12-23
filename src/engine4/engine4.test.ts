import { describe, expect, it } from 'vitest';
import { allLegal4, applyMove4, createGame4, legalMoves4, onBoard, resign4, sq4 } from './engine4';

describe('four-player chess', () => {
  it('sets up 64 pieces on the cross board', () => {
    const s = createGame4();
    expect(s.board.filter(Boolean).length).toBe(64);
    expect(onBoard(0, 0)).toBe(false);
    expect(onBoard(0, 3)).toBe(true);
    expect(s.board[sq4(0, 7)]?.kind).toBe('K');
  });

  it('gives each side 20 opening moves and rotates turns clockwise', () => {
    let s = createGame4();
    expect(allLegal4(s).length).toBe(20);
    const m = legalMoves4(s, sq4(1, 6)).find((x) => x.to === sq4(3, 6))!;
    s = applyMove4(s, m);
    expect(s.turn).toBe('b');
    expect(allLegal4(s).length).toBe(20);
    const mb = legalMoves4(s, sq4(6, 1)).find((x) => x.to === sq4(6, 3))!;
    s = applyMove4(s, mb);
    expect(s.turn).toBe('y');
  });

  it('removes a resigning player and skips them', () => {
    let s = createGame4();
    s = resign4(s, 'b');
    expect(s.alive.b).toBe(false);
    expect(s.board.filter(Boolean).length).toBe(48);
    const m = legalMoves4(s, sq4(1, 6)).find((x) => x.to === sq4(3, 6))!;
    s = applyMove4(s, m);
    expect(s.turn).toBe('y');
  });

  it('declares the last player standing the winner', () => {
    let s = createGame4();
    s = resign4(s, 'b');
    s = resign4(s, 'y');
    s = resign4(s, 'g');
    expect(s.result?.winner).toBe('r');
  });
});
