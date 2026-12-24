import { describe, expect, it } from 'vitest';
import { reduce, type Action } from './actions';
import { DEFAULT_SETTINGS, accuse, activateAgent, agentAvailability, applyMove, createGame, legalMoves, sqAt } from './engine';
import type { GameState, Piece, Settings } from './types';
import { cleanSettings, isGameState } from './validate';
import { viewFor } from './view';
import type { GuestRoom, HostRoom } from '../net/room';
import { GuestSession2, HostSession2 } from '../session/session2';

const sq = (name: string) => sqAt(Number(name[1]) - 1, 'abcdefgh'.indexOf(name[0]));
const plain: Settings = { ...DEFAULT_SETTINGS, shrink: false, mines: false, sleeperAgent: false, secretQueen: false };
const none = { secretQueenId: null, agentTargetId: null, mines: [] };

function play(s: GameState, from: string, to: string): GameState {
  const m = legalMoves(s, sq(from)).find((x) => x.to === sq(to));
  if (!m) throw new Error(`illegal ${from}-${to}`);
  return applyMove(s, m);
}

describe('input from other players', () => {
  it('ignores malformed actions instead of failing', () => {
    const s = createGame(plain);
    const junk = [null, undefined, 7, 'move', {}, { t: 'move' }, { t: 'move', move: null }, { t: 'move', move: { from: 'a', to: 3 } }, { t: 'accuse' }, { t: 'accuse', sq: 1.5 }, { t: 'nope' }];
    for (const a of junk) expect(reduce(s, 'w', a as unknown as Action).state).toBe(s);
    expect(reduce(s, 'w', { t: 'move', move: { from: 99999, to: -4 } } as unknown as Action).state).toBe(s);
  });

  it('repairs settings that are missing, out of range or the wrong type', () => {
    expect(cleanSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(cleanSettings('x')).toEqual(DEFAULT_SETTINGS);
    const s = cleanSettings({ shrink: 'yes', shrinkEvery: 0, minesPerPlayer: 1e9, mines: false, randomStart: true, backRank: ['K'] });
    expect(s).toMatchObject({ shrink: true, shrinkEvery: 10, minesPerPlayer: 2, mines: false, randomStart: false });
    expect(s.backRank).toBeUndefined();
    const rank = ['N', 'R', 'B', 'K', 'Q', 'B', 'R', 'N'];
    expect(cleanSettings({ randomStart: true, backRank: rank })).toMatchObject({ randomStart: true, backRank: rank });
  });

  it('places each mine once, however often it is listed', () => {
    const s = createGame({ ...plain, mines: true }, { w: { ...none, mines: [sq('e5'), sq('e5'), 1.5, -3] }, b: none });
    expect(s.mines).toEqual([{ sq: sq('e5'), owner: 'w' }]);
  });

  it('recognises a real game and rejects a broken one', () => {
    const s = createGame(plain);
    expect(isGameState(structuredClone(s))).toBe(true);
    expect(isGameState({ ...s, board: [] })).toBe(false);
    expect(isGameState({ ...s, captured: null })).toBe(false);
    expect(isGameState(null)).toBe(false);
  });

  it('a host survives junk from its guest, and a guest survives junk from its host', () => {
    let toHost: (m: unknown) => void = () => {};
    const guestRoom = { onMessage: (_m: unknown) => {}, onClose: () => {}, send: (m: unknown) => toHost(m), close: () => {} };
    const hostRoom = {
      code: 'ABC234',
      onJoin: (_id: string) => {},
      onLeave: (_id: string) => {},
      onMessage: (_id: string, _m: unknown) => {},
      send: (_id: string, m: unknown) => guestRoom.onMessage(structuredClone(m)),
      broadcast: () => {},
      kick: () => {},
      close: () => {},
    };
    const host = new HostSession2(hostRoom as unknown as HostRoom, plain, 'Ann');
    toHost = (m) => hostRoom.onMessage('g', m);
    hostRoom.onJoin('g');
    const guest = new GuestSession2(guestRoom as unknown as GuestRoom, plain, 'Ann', 'ABC234');
    host.submitSetup(none);
    guest.submitSetup(none);
    const before = host.getSnap().state;
    for (const m of [null, 5, 'x', {}, { t: 'action' }, { t: 'action', action: { t: 'move' } }, { t: 'setup' }, { t: 'action', action: { t: 'draw' } }]) {
      expect(() => toHost(m)).not.toThrow();
    }
    expect(host.getSnap().state).toBe(before);
    const shown = guest.getSnap().state;
    for (const m of [null, 5, { t: 'state2' }, { t: 'state2', state: { board: 'x' } }, { t: 'private' }, { t: 'notice', text: {} }]) {
      expect(() => guestRoom.onMessage(m)).not.toThrow();
    }
    expect(guest.getSnap().state).toBe(shown);
    expect(typeof guest.getSnap().notice).toBe('string');
  });
});

describe('hidden information', () => {
  const setup = { w: { ...none, agentTargetId: 'bP0' }, b: { ...none, agentTargetId: 'wP7' } };
  const rules = { ...plain, sleeperAgent: true, spyHunt: true };
  const shuffle = (s: GameState, n: number) => {
    const w = [['g1', 'f3'], ['f3', 'g1']];
    const b = [['g8', 'f6'], ['f6', 'g8']];
    for (let i = 0; i < n; i++) {
      s = play(s, w[i % 2][0], w[i % 2][1]);
      s = play(s, b[i % 2][0], b[i % 2][1]);
    }
    return s;
  };

  it('does not tell a player which pawn the opponent interrogated', () => {
    const s = accuse(play(createGame(rules, setup), 'e2', 'e4'), sq('a7')).state;
    expect(s.events.find((e) => e.kind === 'accuse')?.sq).toBe(sq('a7'));
    expect(viewFor(s, 'w').events.find((e) => e.kind === 'accuse')).toEqual({ kind: 'accuse', text: 'Black ran a spy hunt' });
  });

  it('keeps a caught agent secret until its owner tries to wake it, then says so', () => {
    let s = accuse(play(createGame(rules, setup), 'e2', 'e4'), sq('a7')).state;
    s = shuffle(s, 9);
    expect(viewFor(s, 'w').agents.w.status).toBe('hidden');
    expect(agentAvailability(viewFor(s, 'w'), 'w')).toBe('ready');
    const failed = activateAgent(s);
    expect(failed.consumed).toBe(true);
    const seen = viewFor(failed.state, 'w');
    expect(seen.agents.w.status).toBe('busted');
    expect(agentAvailability(seen, 'w')).toBe('used');
    // The turn is not wasted a second time.
    const again = play(failed.state, 'f6', 'g8');
    expect(activateAgent(again).state).toBe(again);
  });

  it('keeps a secret queen that fell off the board secret', () => {
    const s = createGame({ ...plain, secretQueen: true }, { w: none, b: { ...none, secretQueenId: 'bN1' } });
    const fallen: Piece = { ...s.board[sq('b8')]! };
    const v = viewFor({ ...s, voided: [fallen] }, 'w');
    expect(v.voided[0].secretQueen).toBe(false);
  });
});

describe('collapse', () => {
  it('promotes a pawn left on the new last rank', () => {
    const s = createGame({ ...plain, shrink: true, shrinkEvery: 2 });
    const board: (Piece | null)[] = Array(64).fill(null);
    const take = (from: string, to: string, patch: Partial<Piece> = {}) => (board[sq(to)] = { ...s.board[sq(from)]!, moved: true, ...patch });
    take('e1', 'c3');
    take('e8', 'f5');
    take('e2', 'e7');
    take('d7', 'd2');
    let g: GameState = { ...s, board };
    g = play(g, 'c3', 'c4');
    g = play(g, 'f5', 'f4');
    g = play(g, 'c4', 'c3');
    g = play(g, 'f4', 'f5');
    expect(g.hi).toBe(6);
    expect(g.board[sq('e7')]).toMatchObject({ color: 'w', kind: 'Q' });
    expect(g.board[sq('d2')]).toMatchObject({ color: 'b', kind: 'Q' });
  });
});
