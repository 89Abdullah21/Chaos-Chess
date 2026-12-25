import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, dealSettings } from '../engine/engine';
import type { SetupChoice } from '../engine/types';
import type { HostMsg } from '../net/protocol';
import type { GuestRoom, HostRoom } from '../net/room';
import { GuestSession2, HostSession2 } from './session2';
import { GuestSession4, HostSession4 } from './session4';
import { GroupCall } from './groupCall';
import { VoiceCall } from './voice';

/** An in-memory room: messages arrive instantly, copied as they would be on the wire. */
function fakeRoom() {
  const guests = new Map<string, GuestRoom>();
  const host = {
    code: 'ABC234',
    onJoin: (_id: string) => {},
    onLeave: (_id: string) => {},
    onMessage: (_id: string, _msg: unknown) => {},
    send: (id: string, msg: unknown) => guests.get(id)?.onMessage?.(structuredClone(msg)),
    broadcast: (msg: unknown) => guests.forEach((_, id) => host.send(id, msg)),
    kick: () => {},
    close: () => guests.forEach((g) => g.onClose()),
  };
  const join = (id: string) => {
    const early: HostMsg[] = [];
    const guest = {
      onMessage: (m: unknown) => void early.push(m as HostMsg),
      onClose: () => {},
      send: (msg: unknown) => host.onMessage(id, structuredClone(msg)),
      close: () => {
        guests.delete(id);
        host.onLeave(id);
      },
    } as unknown as GuestRoom;
    guests.set(id, guest);
    host.onJoin(id);
    return { guest, welcome: early[0] };
  };
  return { host: host as unknown as HostRoom, join };
}

const plain = { ...DEFAULT_SETTINGS, secretQueen: false, sleeperAgent: false, mines: false, spyHunt: false };
const none: SetupChoice = { secretQueenId: null, agentTargetId: null, mines: [] };

function finished2() {
  const room = fakeRoom();
  const host = new HostSession2(room.host, plain, 'Ann');
  const guest = new GuestSession2(room.join('g').guest, plain, 'Ann', 'ABC234');
  host.submitSetup(none);
  guest.submitSetup(none);
  host.dispatch({ t: 'resign' });
  expect(guest.getSnap().state?.result?.winner).toBe('b');
  return { host, guest };
}

describe('voice in online games', () => {
  it('starts on both sides when a two-player game does, and not before', () => {
    const start = vi.spyOn(VoiceCall.prototype, 'start').mockResolvedValue();
    const room = fakeRoom();
    const host = new HostSession2(room.host, plain, 'Ann');
    const guest = new GuestSession2(room.join('g').guest, plain, 'Ann', 'ABC234');
    host.submitSetup(none);
    expect(start).not.toHaveBeenCalled();
    guest.submitSetup(none);
    expect(new Set(start.mock.contexts)).toEqual(new Set([host.voice, guest.voice]));
    start.mockRestore();
  });

  it('starts for everyone when a four-player game does, unless the host is alone with computers', () => {
    const start = vi.spyOn(GroupCall.prototype, 'start').mockResolvedValue();
    const alone = new HostSession4(fakeRoom().host, 'Ann', 'easy');
    alone.start();
    expect(start).not.toHaveBeenCalled();
    alone.leave();
    const room = fakeRoom();
    const host = new HostSession4(room.host, 'Ann', 'easy');
    const guest = new GuestSession4(room.join('g').guest, 'b', 'ABC234');
    expect(start).not.toHaveBeenCalled();
    host.start();
    expect(new Set(start.mock.contexts)).toEqual(new Set([host.voice, guest.voice]));
    host.leave();
    start.mockRestore();
  });
});

describe('two-player rematch', () => {
  it.each(['host', 'guest'] as const)('starts a new game once both agree (%s asks first)', (first) => {
    const { host, guest } = finished2();
    const [a, b] = first === 'host' ? [host, guest] : [guest, host];
    a.requestRematch();
    expect(a.getSnap()).toMatchObject({ phase: 'game', rematch: 'sent' });
    expect(b.getSnap()).toMatchObject({ phase: 'game', rematch: 'received' });
    b.requestRematch();
    for (const s of [host, guest]) expect(s.getSnap()).toMatchObject({ phase: 'setup', state: null, rematch: 'none' });
    guest.submitSetup(none);
    host.submitSetup(none);
    for (const s of [host, guest]) {
      expect(s.getSnap().phase).toBe('game');
      expect(s.getSnap().state).toMatchObject({ result: null, turn: 'w', log: [] });
    }
  });

  it('shuffles the pieces again, identically for both players', () => {
    const room = fakeRoom();
    const host = new HostSession2(room.host, dealSettings({ ...plain, randomStart: true }), 'Ann');
    const { guest: link, welcome } = room.join('g');
    if (welcome.t !== 'welcome' || welcome.mode !== '2p') throw new Error('no welcome');
    const guest = new GuestSession2(link, welcome.settings, 'Ann', 'ABC234');
    const seen = new Set<string>();
    for (let i = 0; i < 10; i++) {
      const dealt = host.getSnap().settings.backRank;
      expect(dealt).toHaveLength(8);
      expect(guest.getSnap().settings.backRank).toEqual(dealt);
      host.submitSetup(none);
      guest.submitSetup(none);
      expect(guest.getSnap().state!.board.slice(0, 8).map((p) => p!.kind)).toEqual(dealt);
      seen.add(dealt!.join(''));
      host.dispatch({ t: 'resign' });
      host.requestRematch();
      guest.requestRematch();
    }
    expect(seen.size).toBeGreaterThan(5);
  });

  it('cannot be requested mid-game or after the opponent leaves', () => {
    const { host, guest } = finished2();
    guest.leave();
    host.requestRematch();
    expect(host.getSnap()).toMatchObject({ rematch: 'none', oppConnected: false });
  });
});

describe('four-player rematch', () => {
  it('lets guests ask and the host restart with the same players', () => {
    const room = fakeRoom();
    const host = new HostSession4(room.host, 'Ann', 'easy');
    const guests = ['x', 'y', 'z'].map((id) => {
      const { guest, welcome } = room.join(id);
      if (welcome.t !== 'welcome' || welcome.mode !== '4p') throw new Error('no welcome');
      const s = new GuestSession4(guest, welcome.seat, 'ABC234');
      guest.send({ t: 'hello', name: id });
      return s;
    });
    host.start();
    guests[0].requestRematch(); // ignored: the game is still on
    host.resign();
    guests[0].resign();
    guests[1].resign();
    expect(host.getSnap().state?.result).toBeTruthy();

    guests[0].requestRematch();
    expect(host.getSnap().seats.map((s) => !!s.rematch)).toEqual([false, true, false, false]);
    host.requestRematch();
    for (const s of [host, ...guests]) {
      expect(s.getSnap().state).toMatchObject({ result: null, ply: 0, out: [] });
      expect(s.getSnap().seats.map((x) => x.name)).toEqual(['Ann', 'x', 'y', 'z']);
      expect(s.getSnap().seats.some((x) => x.rematch)).toBe(false);
    }
  });
});

describe('matched with a stranger', () => {
  const start = () => {
    const room = fakeRoom();
    const host = new HostSession2(room.host, plain, 'Ann', true);
    const { guest: link } = room.join('g');
    const guest = new GuestSession2(link, plain, 'Ann', 'ABC234', true);
    return { host, guest, link };
  };

  it.each(['host', 'guest'] as const)('gives the win to whoever stays (%s leaves)', (who) => {
    const { host, guest } = start();
    host.submitSetup(none);
    guest.submitSetup(none);
    const [quits, stays] = who === 'host' ? [host, guest] : [guest, host];
    quits.leave();
    expect(stays.getSnap().state?.result?.winner).toBe(who === 'host' ? 'b' : 'w');
  });

  it('ignores a forced draw and a malformed setup', () => {
    const { host, link } = start();
    link.send({ t: 'setup', choice: { mines: 'x' } });
    host.submitSetup(none);
    expect(host.getSnap().phase).toBe('game');
    link.send({ t: 'action', action: { t: 'draw' } });
    expect(host.getSnap().state?.result).toBeNull();
  });
});
