import { describe, expect, it } from 'vitest';
import { RelaySession, type RelayMsg, type RelaySessionPeer } from './relaySession';

const wait = (ms = 15) => new Promise((r) => setTimeout(r, ms));

async function until(what: () => boolean) {
  for (let i = 0; i < 400 && !what(); i++) await wait(5);
  expect(what()).toBe(true);
}

/** Players sharing one pretend relay, which can lose, repeat or record packets. */
function call(n: number) {
  const w = {
    now: 1000,
    copies: 1,
    /** Return false to lose a packet on its way from one player to another. */
    passes: (_from: number, _to: number) => true,
    sent: [] as { from: number; packet: Uint8Array }[],
    sessions: [] as RelaySession[],
    heard: [] as { by: number; from: number; ts: number; block: number[] }[],
    up: new Map<string, boolean>(),
    handles: new Map<string, RelaySessionPeer>(),
    /** Share keys between two players, as joining a call does. */
    link(a: number, b: number) {
      for (const [x, y] of [[a, b], [b, a]]) {
        const send = (m: RelayMsg) => queueMicrotask(() => w.handles.get(`${y}>${x}`)?.receive(structuredClone(m)));
        w.handles.set(`${x}>${y}`, w.sessions[x].peer(y, send, (up) => w.up.set(`${x}>${y}`, up)));
      }
    },
    /** Let time pass, a quarter of a second at a go. */
    async run(ms: number) {
      for (let t = 0; t < ms; t += 250) {
        w.now += 250;
        w.sessions.forEach((s) => s.tick(w.now));
        await wait();
      }
    },
    isUp: (a: number, b: number) => w.up.get(`${a}>${b}`) === true,
  };
  for (let i = 0; i < n; i++) {
    w.sessions.push(
      new RelaySession(
        i,
        (packet) => {
          w.sent.push({ from: i, packet: packet.slice() });
          for (let c = 0; c < w.copies; c++) w.sessions.forEach((s, to) => to !== i && w.passes(i, to) && s.receive(i, packet.slice()));
        },
        (from, ts, block) => w.heard.push({ by: i, from, ts, block: [...block] }),
        () => w.now,
      ),
    );
  }
  return w;
}

describe('voice over the relay', () => {
  it('connects two players once each can hear the other', async () => {
    const w = call(2);
    w.link(0, 1);
    await w.run(1500);
    expect([w.isUp(0, 1), w.isUp(1, 0)]).toEqual([true, true]);
  });

  it('delivers sound once, even when every packet arrives twice', async () => {
    const w = call(2);
    w.copies = 2;
    w.link(0, 1);
    await w.run(1000);
    w.sessions[0].sendSound(4_000_000_000, new Uint8Array([1, 2, 3, 4, 5]));
    w.sessions[0].sendSound(2560, new Uint8Array([9]));
    await until(() => w.heard.length >= 2);
    await wait(30);
    expect(w.heard).toEqual([
      { by: 1, from: 0, ts: 4_000_000_000, block: [1, 2, 3, 4, 5] },
      { by: 1, from: 0, ts: 2560, block: [9] },
    ]);
  });

  it('is not connected when sound gets through one way only', async () => {
    const w = call(2);
    w.passes = (from) => from !== 0;
    w.link(0, 1);
    await w.run(2500);
    expect([w.isUp(0, 1), w.isUp(1, 0)]).toEqual([false, false]);
  });

  it('notices when the other player can no longer be heard, and when they are back', async () => {
    const w = call(2);
    w.link(0, 1);
    await w.run(1500);
    w.passes = () => false;
    await w.run(8000);
    expect([w.isUp(0, 1), w.isUp(1, 0)]).toEqual([false, false]);
    w.passes = () => true;
    await w.run(2500);
    expect([w.isUp(0, 1), w.isUp(1, 0)]).toEqual([true, true]);
  });

  it('keeps out anyone who was not given a key, and ignores damaged or repeated packets', async () => {
    const w = call(3);
    w.link(0, 1);
    // Player 2 listens to the same relay and even expects player 0, but was never let in.
    w.sessions[2].peer(0, () => {}, () => {});
    await w.run(1000);
    w.sessions[0].sendSound(1, new Uint8Array([7, 7, 7]));
    await until(() => w.heard.length === 1);
    expect(w.heard[0].by).toBe(1);
    const { packet } = w.sent[w.sent.length - 1];
    const damaged = packet.slice();
    damaged[damaged.length - 1] ^= 1;
    const renumbered = packet.slice();
    renumbered[5] ^= 1;
    for (const p of [damaged, renumbered, packet, packet.slice(0, 10), new Uint8Array(5000)]) w.sessions[1].receive(0, p);
    await wait(40);
    expect(w.heard).toHaveLength(1);
  });

  it('changes its key when somebody leaves, so they cannot go on listening', async () => {
    const w = call(3);
    w.link(0, 1);
    w.link(0, 2);
    w.link(1, 2);
    await w.run(1500);
    expect([w.isUp(0, 1), w.isUp(0, 2), w.isUp(1, 2)]).toEqual([true, true, true]);
    w.sessions[0].sendSound(1, new Uint8Array([1]));
    await until(() => w.heard.length === 2);
    // Player 2 leaves the call as far as the others know, but keeps listening.
    w.handles.get('0>2')!.close();
    w.handles.get('1>2')!.close();
    await w.run(2000);
    w.heard.length = 0;
    w.sessions[0].sendSound(2, new Uint8Array([2]));
    w.sessions[1].sendSound(3, new Uint8Array([3]));
    await until(() => w.heard.length >= 2);
    await wait(40);
    expect(w.heard.map((h) => h.by).sort()).toEqual([0, 1]);
    expect([w.isUp(0, 1), w.isUp(1, 0)]).toEqual([true, true]);
  });

  it('keeps hearing a speaker while somebody else comes and goes again and again', async () => {
    const w = call(3);
    w.link(0, 1);
    await w.run(1500);
    let said = 0;
    const say = async () => {
      w.sessions[0].sendSound(++said, new Uint8Array([said]));
      await wait(30);
    };
    for (let round = 0; round < 6; round++) {
      w.link(0, 2);
      w.link(1, 2);
      await w.run(500);
      await say();
      w.handles.get('0>2')!.close();
      w.handles.get('1>2')!.close();
      w.handles.get('2>0')!.close();
      w.handles.get('2>1')!.close();
      await w.run(500);
      await say();
    }
    const got = w.heard.filter((h) => h.by === 1 && h.from === 0).map((h) => h.ts);
    expect(got).toEqual(Array.from({ length: said }, (_, i) => i + 1));
    expect([w.isUp(0, 1), w.isUp(1, 0)]).toEqual([true, true]);
  });

  it('shrugs off junk set-up messages', async () => {
    const w = call(2);
    w.link(0, 1);
    const h = w.handles.get('0>1')!;
    for (const m of [null, 5, {}, { k: 'rk' }, { k: 'rk', pub: '!!' }, { k: 'rs', id: 999, iv: 'x', box: 'y' }, { k: 'rs', id: 1, iv: 'AAAA', box: 'AAAA' }]) {
      expect(() => h.receive(m as RelayMsg)).not.toThrow();
    }
    await w.run(1500);
    expect([w.isUp(0, 1), w.isUp(1, 0)]).toEqual([true, true]);
  });

  it('does not let someone who joins later open what was said before', async () => {
    const w = call(3);
    w.link(0, 1);
    await w.run(1500);
    w.sessions[0].sendSound(1, new Uint8Array([1]));
    await until(() => w.heard.length === 1);
    const earlier = w.sent.filter((x) => x.from === 0).map((x) => x.packet);
    // Player 2 joins, having recorded everything that went through the relay so far.
    w.link(0, 2);
    w.link(1, 2);
    await w.run(3000);
    expect([w.isUp(0, 2), w.isUp(2, 0), w.isUp(1, 2)]).toEqual([true, true, true]);
    w.heard.length = 0;
    for (const p of earlier) w.sessions[2].receive(0, p);
    await wait(60);
    expect(w.heard).toEqual([]);
    // What is said from now on reaches both listeners.
    w.sessions[0].sendSound(2, new Uint8Array([2]));
    await until(() => w.heard.length === 2);
    expect(w.heard.map((h) => h.by).sort()).toEqual([1, 2]);
  });

  it('is not silenced by a flood of junk sent in a speaker\'s name', async () => {
    const w = call(2);
    w.link(0, 1);
    await w.run(1500);
    const real = w.sent.filter((x) => x.from === 0).pop()!.packet;
    // Thousands of made-up packets with the right key number and counts nobody has used.
    for (let i = 0; i < 3000; i++) {
      const junk = crypto.getRandomValues(new Uint8Array(40));
      junk.set(real.subarray(0, 2));
      junk[2] = 0x40;
      w.sessions[1].receive(0, junk);
    }
    w.sessions[0].sendSound(7, new Uint8Array([7]));
    await until(() => w.heard.length === 1);
    await w.run(3000);
    expect([w.isUp(0, 1), w.isUp(1, 0)]).toEqual([true, true]);
  });

  it('keeps answering from what it hears when its own timer has stalled', async () => {
    const w = call(2);
    w.link(0, 1);
    await w.run(1500);
    expect([w.isUp(0, 1), w.isUp(1, 0)]).toEqual([true, true]);
    // Player 1's page is hidden: only player 0's timer runs, for longer than silence is tolerated.
    for (let t = 0; t < 12_000; t += 250) {
      w.now += 250;
      w.sessions[0].tick(w.now);
      await wait();
    }
    expect([w.isUp(0, 1), w.isUp(1, 0)]).toEqual([true, true]);
  });
});
