import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../engine/engine';
import { codeLock, matchKey, Pairing, type MatchFrame } from './match';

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

describe('matchmaking where anyone can listen', () => {
  it('locks a room code so that only the chosen opponent can read it', async () => {
    const [a, b, eve] = await Promise.all([codeLock(), codeLock(), codeLock()]);
    const box = await a.seal('ABC234', b.pub);
    expect(box).not.toContain('ABC234');
    expect(await b.open(box, a.pub)).toBe('ABC234');
    // A listener has both public keys and the box, and still cannot open it.
    expect(await eve.open(box, a.pub)).toBeNull();
    expect(await eve.open(box, b.pub)).toBeNull();
    // Nor does the opponent accept a box locked by somebody else, or junk.
    expect(await b.open(await eve.seal('EVIL00', b.pub), a.pub)).toBeNull();
    expect(await b.open('junk', a.pub)).toBeNull();
    expect(await b.open(box, 'junk')).toBeNull();
  });

  it('never shows the code in the lobby, and ignores a room that the opponent did not lock', async () => {
    const locks = { a: await codeLock(), b: await codeLock() };
    const eve = await codeLock();
    const wire: MatchFrame[] = [];
    const said: MatchFrame[] = [];
    const joined: string[] = [];
    const make = (id: 'a' | 'b'): Pairing =>
      new Pairing(
        id,
        (f) => void (wire.push(f), said.push(f)),
        { onHost: () => players.a.sendRoom('SECRET'), onJoin: (code) => void joined.push(code), onCancel: () => {} },
        locks[id],
      );
    const players = { a: make('a'), b: make('b') };
    const pass = () => {
      while (wire.length) {
        const f = wire.shift()!;
        players.a.receive(f, now);
        players.b.receive(f, now);
      }
    };
    const settle = () => new Promise((r) => setTimeout(r, 30));
    let now = 1000;
    players.a.tick(now);
    players.b.tick(now);
    pass();
    // They have paired; before the real room arrives, a listener sends one of its own in the host's name.
    players.b.receive({ k: 'room', f: 'a', to: 'b', code: await eve.seal('EVIL00', locks.b.pub) }, now);
    for (let i = 0; i < 4 && !joined.length; i++) {
      await settle();
      now += 1000;
      players.a.tick(now);
      players.b.tick(now);
      pass();
    }
    await settle();
    expect(joined).toEqual(['SECRET']);
    expect(JSON.stringify(said)).not.toContain('SECRET');
    expect(said.some((f) => f.k === 'offer' && f.pub === locks.a.pub)).toBe(true);
  });

  it('does not answer an offer whose key has changed', () => {
    const out: MatchFrame[] = [];
    const p = new Pairing('b', (f) => void out.push(f), { onHost: () => {}, onJoin: () => {}, onCancel: () => {} });
    p.receive({ k: 'offer', f: 'a', to: 'b', pub: 'first' }, 0);
    p.receive({ k: 'offer', f: 'a', to: 'b', pub: 'first' }, 1);
    p.receive({ k: 'offer', f: 'a', to: 'b', pub: 'other' }, 2);
    expect(out.filter((f) => f.k === 'accept')).toHaveLength(2);
  });
});
