import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../engine/engine';
import { matchKey, Pairing, type MatchFrame } from './match';

/** A lobby where everyone hears everything, on a hand-driven clock. */
function lobby(ids: string[], lose: (f: MatchFrame) => boolean = () => false) {
  let now = 0;
  const wire: MatchFrame[] = [];
  const hosted = new Set<string>();
  const joined = new Map<string, string>();
  const cancelled: string[] = [];
  const players = new Map<string, Pairing>();
  const add = (id: string) => {
    const p: Pairing = new Pairing(id, (f) => void (lose(f) || wire.push(f)), {
      onHost: () => {
        hosted.add(id);
        p.sendRoom(`room-${id}`);
      },
      onJoin: (code) => joined.set(id, code),
      onCancel: () => cancelled.push(id),
    });
    players.set(id, p);
  };
  ids.forEach(add);
  const run = (seconds: number) => {
    for (let i = 0; i < seconds; i++) {
      now += 1000;
      players.forEach((p) => p.tick(now));
      while (wire.length) {
        const f = wire.shift()!;
        players.forEach((p) => p.receive(f, now));
      }
    }
  };
  return { run, add, players, hosted, joined, cancelled };
}

describe('matchmaking', () => {
  it('pairs two players: one hosts, the other joins that room', () => {
    const l = lobby(['a', 'b']);
    l.run(3);
    expect([...l.hosted]).toEqual(['a']);
    expect([...l.joined]).toEqual([['b', 'room-a']]);
  });

  it('keeps one player waiting until somebody comes', () => {
    const l = lobby(['m']);
    l.run(60);
    expect(l.hosted.size + l.joined.size).toBe(0);
    l.add('z');
    l.run(3);
    expect(l.joined.get('z')).toBe('room-m');
  });

  it('pairs a crowd with nobody matched twice', () => {
    const ids = Array.from({ length: 20 }, (_, i) => `p${String(i).padStart(2, '0')}`);
    const l = lobby(ids);
    l.run(120);
    expect(l.hosted.size).toBe(10);
    expect(l.joined.size).toBe(10);
    expect(new Set([...l.hosted, ...l.joined.keys()]).size).toBe(20);
    expect(new Set(l.joined.values()).size).toBe(10);
  });

  it('survives lost messages', () => {
    let n = 0;
    const l = lobby(['a', 'b'], () => n++ % 3 === 0);
    l.run(60);
    expect(l.joined.get('b')).toBe('room-a');
  });

  it('goes back to looking when the opponent cancels', () => {
    const l = lobby(['a', 'b']);
    l.run(3);
    l.players.get('b')!.abandon();
    l.players.delete('b');
    l.add('c');
    l.run(5);
    expect(l.cancelled).toEqual(['a']);
    expect(l.joined.get('c')).toBe('room-a');
  });

  it('only matches the same rules, ignoring options that are switched off', () => {
    const key = matchKey(DEFAULT_SETTINGS);
    expect(matchKey({ ...DEFAULT_SETTINGS, randomStart: true })).not.toBe(key);
    expect(matchKey({ ...DEFAULT_SETTINGS, shrinkEvery: 6 })).not.toBe(key);
    expect(matchKey({ ...DEFAULT_SETTINGS, mines: false })).not.toBe(key);
    const off = { ...DEFAULT_SETTINGS, shrink: false };
    expect(matchKey({ ...off, shrinkEvery: 6 })).toBe(matchKey(off));
  });
});
