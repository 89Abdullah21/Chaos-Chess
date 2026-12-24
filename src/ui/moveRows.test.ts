import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, activateAgent, applyMove, createGame, legalMoves, resign } from '../engine/engine';
import type { GameState } from '../engine/types';
import { allLegal4, applyMove4, createGame4, resign4, type State4 } from '../engine4/engine4';
import { viewFor } from '../engine/view';
import type { GuestRoom } from '../net/room';
import { GuestSession2 } from '../session/session2';
import { record } from '../session/timeline';
import { moveNumberAt, rows2, rows4 } from './moveRows';

const plain = { ...DEFAULT_SETTINGS, shrink: false, secretQueen: false, sleeperAgent: false, spyHunt: false, mines: false, randomStart: false };
const none = { secretQueenId: null, agentTargetId: null, mines: [] };
const sq = (n: string) => (Number(n[1]) - 1) * 8 + (n.charCodeAt(0) - 97);
const step = (s: GameState, m: string) => {
  const mv = legalMoves(s, sq(m.slice(0, 2))).find((x) => x.to === sq(m.slice(2)));
  if (!mv) throw new Error(`illegal ${m}`);
  return applyMove(s, mv);
};
const playAll = (start: GameState, moves: string[]) => moves.reduce((l, m) => record(l, step(l[l.length - 1], m)), record([], start));

describe('game history', () => {
  it('keeps every position in order', () => {
    const list = playAll(createGame(plain), ['e2e4', 'e7e5', 'g1f3']);
    expect(list.map((s) => s.ply)).toEqual([0, 1, 2, 3]);
    expect(list[1].board[sq('e4')]).toBeTruthy();
    expect(list[0].board[sq('e2')]).toBeTruthy();
  });

  it('puts a resignation on the last position and starts over for a new game', () => {
    const list = playAll(createGame(plain), ['e2e4']);
    const done = record(list, resign(list[1], 'b'));
    expect(done).toHaveLength(2);
    expect(done[1].result).toBeTruthy();
    expect(record(done, createGame(plain))).toHaveLength(1);
    expect(record(done, null)).toEqual([]);
  });
});

describe('online history', () => {
  it('misses nothing when positions arrive back to back, and clears for a rematch', () => {
    const room = { send() {}, close() {} } as unknown as GuestRoom;
    const guest = new GuestSession2(room, plain, 'Host', 'ABC234');
    const list = playAll(createGame(plain), ['e2e4', 'e7e5', 'g1f3']);
    for (const s of list) room.onMessage!({ t: 'state2', state: viewFor(s, 'b') });
    expect(guest.positions.map((s) => s.ply)).toEqual([0, 1, 2, 3]);
    room.onMessage!({ t: 'rematch-start', settings: plain });
    expect(guest.positions).toEqual([]);
  });
});

describe('move table', () => {
  it('numbers moves in white and black columns', () => {
    const list = playAll(createGame(plain), ['e2e4', 'e7e5', 'g1f3']);
    const rows = rows2(list[3].log, list);
    expect(rows.map((r) => [r.no, r.cells.map((c) => c?.step ?? null)])).toEqual([
      [1, [1, 2]],
      [2, [3, null]],
    ]);
    expect([0, 1, 2, 3].map((i) => moveNumberAt(rows, i))).toEqual([0, 1, 1, 2]);
  });

  it('links a mine to the move that set it off', () => {
    const start = createGame({ ...plain, mines: true }, { w: none, b: { ...none, mines: [sq('e4')] } });
    const list = playAll(start, ['e2e4', 'e7e5']);
    const [row] = rows2(list[2].log, list);
    expect(row.cells.map((c) => c!.step)).toEqual([1, 2]);
    expect(row.notes.map((n) => n.step)).toEqual([1]);
  });

  it('gives a woken agent its own turn in the table', () => {
    const start = createGame({ ...plain, sleeperAgent: true }, { w: { ...none, agentTargetId: 'bP0' }, b: none });
    const shuffle = Array.from({ length: 9 }, (_, i) => (i % 2 ? ['f3g1', 'f6g8'] : ['g1f3', 'g8f6'])).flat();
    let list = playAll(start, shuffle);
    const woke = activateAgent(list[list.length - 1]);
    expect(woke.ok).toBe(true);
    list = record(list, woke.state);
    const rows = rows2(woke.state.log, list);
    expect(rows[9]).toMatchObject({ no: 10, cells: [{ text: 'Agent a7', step: 19 }, null] });
  });

  it('keeps four-player rounds lined up after someone is knocked out', () => {
    let list: State4[] = record<State4>([], createGame4());
    const move = () => {
      const s = list[list.length - 1];
      list = record(list, applyMove4(s, allLegal4(s)[0]));
    };
    move(); // red
    list = record(list, resign4(list[1], 'b')); // blue leaves on their turn
    move(); // yellow
    move(); // green
    move(); // red again
    const s = list[list.length - 1];
    const rows = rows4(s.log, list);
    expect(rows.map((r) => r.cells.map((c) => c?.step ?? null))).toEqual([
      [1, null, 3, 4],
      [5, null, null, null],
    ]);
    expect(rows[0].notes[0].step).toBe(2);
  });
});
