import { describe, expect, it, vi } from 'vitest';
import type { P4 } from '../engine4/engine4';
import type { GuestRoom, HostRoom } from '../net/room';
import { GroupCall, VoiceHub, type FromHub, type ToHub } from './groupCall';
import { GuestSession4, HostSession4 } from './session4';
import type { VoiceDeps } from './voiceLink';

const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};

/** A host and `n` guests wired straight to each other. */
function room(n: number) {
  const inbox = new Map<string, (m: unknown) => void>();
  const hostRoom = {
    code: 'ABC234',
    onJoin: (_id: string) => {},
    onLeave: (_id: string) => {},
    onMessage: (_id: string, _m: unknown) => {},
    send: (id: string, m: unknown) => inbox.get(id)?.(structuredClone(m)),
    broadcast: (m: unknown) => [...inbox.keys()].forEach((id) => hostRoom.send(id, m)),
    kick() {},
    close() {},
  };
  const host = new HostSession4(hostRoom as unknown as HostRoom, 'Ann', 'easy');
  const guests = Array.from({ length: n }, (_, i) => {
    const id = `g${i}`;
    const gr = { onMessage: (_m: unknown) => {}, onClose: () => {}, send: (m: unknown) => hostRoom.onMessage(id, structuredClone(m)), close() {} };
    let guest!: GuestSession4;
    inbox.set(id, (m) => {
      const w = m as { t: string; seat: P4 };
      if (w.t === 'welcome') guest = new GuestSession4(gr as unknown as GuestRoom, w.seat, 'ABC234');
      else gr.onMessage(m);
    });
    hostRoom.onJoin(id);
    gr.send({ t: 'hello', name: ['Bob', 'Cat', 'Dan'][i] });
    return guest;
  });
  return { host, guests, hostRoom, inbox };
}
const lines = (s: HostSession4 | GuestSession4) => s.chat.getSnap().messages.map((m) => `${m.mine ? 'me' : m.by!.name}: ${m.text}`);

describe('4-player room chat', () => {
  it('reaches everyone once, with the right name', () => {
    const { host, guests: [bob, cat] } = room(2);
    host.chat.send('hi all 👋');
    bob.chat.send('hello');
    expect(lines(host)).toEqual(['me: hi all 👋', 'Bob: hello']);
    expect(lines(bob)).toEqual(['Ann: hi all 👋', 'me: hello']);
    expect(lines(cat)).toEqual(['Ann: hi all 👋', 'Bob: hello']);
  });

  it('still passes messages on when the host has muted the chat', () => {
    const { host, guests: [bob, cat] } = room(2);
    host.chat.mute(true);
    bob.chat.send('psst');
    expect(lines(host)).toEqual([]);
    expect(lines(cat)).toEqual(['Bob: psst']);
  });

  it('ignores outsiders, junk and floods, and nobody can pose as someone else', () => {
    const { host, guests: [, cat], hostRoom } = room(2);
    hostRoom.onMessage('nobody', { t: 'chat4', text: 'x' });
    for (const m of [{ t: 'chat4' }, { t: 'chat4', text: 5 }, { t: 'voice4' }, { t: 'voice4', v: { k: 'signal' } }]) {
      expect(() => hostRoom.onMessage('g0', m)).not.toThrow();
    }
    hostRoom.onMessage('g0', { t: 'chat4', from: 'r', text: 'I am Ann' });
    expect(lines(cat)).toEqual(['Bob: I am Ann']);
    for (let i = 0; i < 50; i++) hostRoom.onMessage('g0', { t: 'chat4', text: `spam ${i}` });
    expect(lines(host)).toHaveLength(10);
  });
});

/* ---------------- voice ---------------- */

class FakePc {
  connectionState = 'new';
  remoteDescription: unknown = null;
  onconnectionstatechange: (() => void) | null = null;
  closed = false;
  addTrack() {}
  addTransceiver() {}
  createOffer = async () => ({ type: 'offer', sdp: 'o' });
  createAnswer = async () => ({ type: 'answer', sdp: 'a' });
  setLocalDescription = async () => {};
  setRemoteDescription = async (d: unknown) => void (this.remoteDescription = d);
  addIceCandidate = async () => {};
  close() {
    this.closed = true;
  }
  becomes(s: string) {
    this.connectionState = s;
    this.onconnectionstatechange?.();
  }
}

/** Stands in for the relay: the test says when the two can hear each other through it. */
class FakeRelay {
  closed = false;
  speakerOn = true;
  mic() {}
  speaker(on: boolean) {
    this.speakerOn = on;
  }
  peers: { id: number; up: (up: boolean) => void; used: boolean; closed: boolean; got: unknown[] }[] = [];
  peer(id: number, _send: unknown, up: (up: boolean) => void) {
    const p = { id, up, used: false, closed: false, got: [] as unknown[] };
    this.peers.push(p);
    return { receive: (m: unknown) => void p.got.push(m), use: (on: boolean) => void (p.used = on), close: () => void (p.closed = true) };
  }
  close() {
    this.closed = true;
  }
}

function voices(colors: P4[], withRelay = false) {
  const calls = new Map<P4, GroupCall>();
  const pcs = new Map<P4, FakePc[]>(colors.map((c) => [c, []]));
  const tracks = new Map<P4, { enabled: boolean; live: boolean }>();
  const relays = new Map<P4, FakeRelay>();
  /** Relay connections each player is keeping ready for a call they are not in. */
  const ready = new Map<P4, number>(colors.map((c) => [c, 0]));
  const signals: { from: P4; to: P4; type?: string }[] = [];
  const hub = new VoiceHub((to, m) => calls.get(to)?.receive(structuredClone(m)));
  for (const c of colors) {
    const deps: VoiceDeps = {
      mic: async () => {
        const t = { enabled: true, live: true, stop: () => void (t.live = false) };
        tracks.set(c, t);
        return { getTracks: () => [t], getAudioTracks: () => [t] } as unknown as MediaStream;
      },
      connect: () => {
        const pc = new FakePc();
        pcs.get(c)!.push(pc);
        return pc as unknown as RTCPeerConnection;
      },
      speaker: () => () => {},
      ...(withRelay && {
        relay: (me: number, seats: number) => {
          expect([me, seats]).toEqual([['r', 'b', 'y', 'g'].indexOf(c), 4]);
          const r = new FakeRelay();
          relays.set(c, r);
          return r;
        },
        prepare: (me: number, seats: number) => {
          expect([me, seats]).toEqual([['r', 'b', 'y', 'g'].indexOf(c), 4]);
          ready.set(c, ready.get(c)! + 1);
          let done = false;
          return () => {
            if (!done) ready.set(c, ready.get(c)! - 1);
            done = true;
          };
        },
      }),
    };
    calls.set(c, new GroupCall(c, (m: ToHub) => {
      if (m.k === 'signal' && m.s.k === 'sdp') signals.push({ from: c, to: m.to, type: m.s.type });
      hub.receive(c, structuredClone(m), colors);
    }, deps));
  }
  return { hub, pcs, tracks, signals, relays, ready: () => colors.map((c) => ready.get(c)!), call: (c: P4) => calls.get(c)!, open: (c: P4) => pcs.get(c)!.filter((p) => !p.closed) };
}

describe('4-player room voice', () => {
  it('connects everyone who is in to each other, and nobody else', async () => {
    const v = voices(['r', 'b', 'y', 'g']);
    for (const c of ['y', 'r', 'b'] as P4[]) {
      await v.call(c).start();
      await flush();
    }
    for (const c of ['r', 'b', 'y'] as P4[]) {
      expect(v.open(c)).toHaveLength(2);
      expect(v.open(c).every((p) => p.remoteDescription)).toBe(true);
      expect(v.call(c).getSnap()).toMatchObject({ status: 'in', members: ['r', 'b', 'y'] });
    }
    // One offer and one answer for each of the three pairs.
    expect(v.signals.map((s) => s.type).sort()).toEqual(['answer', 'answer', 'answer', 'offer', 'offer', 'offer']);
    // Green has not joined: no microphone, but can see who is talking.
    expect(v.tracks.has('g')).toBe(false);
    expect(v.call('g').getSnap()).toMatchObject({ status: 'off', members: ['r', 'b', 'y'] });
  });

  it('lets one player leave and come back without disturbing the others', async () => {
    const v = voices(['r', 'b', 'y']);
    await Promise.all((['r', 'b', 'y'] as P4[]).map((c) => v.call(c).start()));
    await flush();
    const between = v.open('r').length;
    expect(between).toBe(2);
    v.call('b').leave();
    expect([v.open('r').length, v.open('b').length, v.open('y').length]).toEqual([1, 0, 1]);
    expect(v.tracks.get('b')!.live).toBe(false);
    await v.call('b').start();
    await flush();
    expect([v.open('r').length, v.open('b').length, v.open('y').length]).toEqual([2, 2, 2]);
    expect(v.open('b').every((p) => p.remoteDescription)).toBe(true);
  });

  it('keeps going when one pair cannot connect', async () => {
    const v = voices(['r', 'b', 'y']);
    for (const c of ['r', 'b', 'y'] as P4[]) await v.call(c).start();
    await flush();
    v.open('r')[0].becomes('connected');
    v.open('r')[1].becomes('failed');
    expect(v.call('r').getSnap()).toMatchObject({ status: 'in', peers: { b: 'live', y: 'failed' } });
  });

  it('tries a pair that failed again, without disturbing the others', async () => {
    vi.useFakeTimers();
    const v = voices(['r', 'b', 'y']);
    for (const c of ['r', 'b', 'y'] as P4[]) await v.call(c).start();
    await flush();
    const redBlue = v.open('r')[0];
    for (const c of ['r', 'b'] as P4[]) v.open(c)[0].becomes('connected');
    v.open('r')[1].becomes('failed');
    vi.advanceTimersByTime(2100);
    await flush();
    // A fresh connection between Red and Yellow, on both sides; Red and Blue keep theirs.
    expect([v.pcs.get('r')!.length, v.pcs.get('y')!.length, v.pcs.get('b')!.length]).toEqual([3, 3, 2]);
    expect(redBlue.closed).toBe(false);
    expect(v.call('r').getSnap().peers).toEqual({ b: 'live', y: 'failed' });
    v.pcs.get('r')![2].becomes('connected');
    expect(v.call('r').getSnap().peers).toEqual({ b: 'live', y: 'live' });
    vi.useRealTimers();
  });

  it('has a mute for the player and a speaker switch for everyone else', async () => {
    const v = voices(['r', 'b', 'y'], true);
    for (const c of ['r', 'b', 'y'] as P4[]) await v.call(c).start();
    await flush();
    await v.call('r').setMic(false);
    v.call('b').setSpeaker(false);
    expect([v.tracks.get('r')!.enabled, v.tracks.get('b')!.enabled]).toEqual([false, true]);
    expect([v.relays.get('r')!.speakerOn, v.relays.get('b')!.speakerOn]).toEqual([true, false]);
    expect([v.call('r').getSnap(), v.call('b').getSnap()]).toMatchObject([
      { status: 'in', micOn: false, speakerOn: true },
      { status: 'in', micOn: true, speakerOn: false },
    ]);
  });

  it('uses the relay for just the pair that cannot connect directly', async () => {
    vi.useFakeTimers();
    const v = voices(['r', 'b', 'y'], true);
    for (const c of ['r', 'b', 'y'] as P4[]) await v.call(c).start();
    await flush();
    const link = (a: P4, b: P4) => v.relays.get(a)!.peers.find((p) => p.id === ['r', 'b', 'y', 'g'].indexOf(b) && !p.closed)!;
    // Red and Blue connect directly; Yellow can only be reached through the relay.
    v.open('r')[0].becomes('connected');
    v.open('b')[0].becomes('connected');
    for (const [a, b] of [['r', 'y'], ['y', 'r'], ['b', 'y'], ['y', 'b']] as [P4, P4][]) link(a, b).up(true);
    vi.advanceTimersByTime(2600);
    expect(v.call('r').getSnap()).toMatchObject({ peers: { b: 'live', y: 'live' }, paths: { b: 'direct', y: 'relay' } });
    expect(v.call('y').getSnap()).toMatchObject({ peers: { r: 'live', b: 'live' }, paths: { r: 'relay', b: 'relay' } });
    expect([link('r', 'b').used, link('r', 'y').used]).toEqual([false, true]);
    // Yellow leaves: the others drop their links to Yellow, and Yellow's relay is shut.
    const yellow = v.relays.get('y')!;
    const redToYellow = link('r', 'y');
    v.call('y').leave();
    expect([yellow.closed, redToYellow.closed]).toEqual([true, true]);
    expect(v.call('r').getSnap()).toMatchObject({ peers: { b: 'live' }, paths: { b: 'direct' } });
    expect(v.call('r').getSnap().paths.y).toBeUndefined();
    vi.useRealTimers();
  });

  it('keeps the relay ready for players who are not in the call', async () => {
    const v = voices(['r', 'b', 'y'], true);
    // Ready from the start, long before anyone joins the call.
    expect(v.ready()).toEqual([1, 1, 1]);
    await v.call('r').start();
    await flush();
    // Red's own relay has taken its connection over.
    expect(v.ready()).toEqual([0, 1, 1]);
    v.call('r').leave();
    expect(v.ready()).toEqual([1, 1, 1]);
    // The game is over for Blue: nothing is left open, and Blue cannot join.
    v.call('b').close();
    expect(v.ready()).toEqual([1, 0, 1]);
    await v.call('b').start();
    expect(v.call('b').getSnap().status).toBe('off');
    expect(v.ready()).toEqual([1, 0, 1]);
  });

  it('drops stale and forged signals', async () => {
    const got: FromHub[] = [];
    const hub = new VoiceHub((_to, m) => m.k === 'signal' && got.push(m));
    hub.receive('r', { k: 'join' }, ['r', 'b']);
    hub.receive('b', { k: 'join' }, ['r', 'b']);
    const s = { k: 'ice', c: {} };
    hub.receive('b', { k: 'signal', to: 'r', a: 2, b: 1, s }, ['r', 'b']);
    expect(got).toHaveLength(1);
    for (const bad of [{ to: 'r', a: 9, b: 1, s }, { to: 'g', a: 2, b: 1, s }, { to: 'b', a: 2, b: 2, s }, { to: 'r', a: 2, b: 1, s: { x: 'y'.repeat(30000) } }]) {
      hub.receive('b', { k: 'signal', ...bad }, ['r', 'b']);
    }
    expect(got).toHaveLength(1);
  });

  it('keeps asking a host that does not answer', async () => {
    vi.useFakeTimers();
    const track = { stop: vi.fn() };
    const sent: ToHub[] = [];
    const call = new GroupCall('b', (m) => sent.push(m), {
      mic: async () => ({ getTracks: () => [track], getAudioTracks: () => [] }) as unknown as MediaStream,
      connect: () => new FakePc() as unknown as RTCPeerConnection,
      speaker: () => () => {},
    });
    await call.start();
    vi.advanceTimersByTime(21_000);
    expect(sent).toEqual([{ k: 'join' }, { k: 'join' }, { k: 'join' }]);
    expect(call.getSnap().status).toBe('joining');
    call.receive({ k: 'members', list: [{ c: 'b', id: 3 }] });
    vi.advanceTimersByTime(60_000);
    expect([call.getSnap().status, sent.length]).toEqual(['in', 3]);
    call.close();
    vi.useRealTimers();
    expect(track.stop).toHaveBeenCalled();
  });

  it('removes a player who disconnects, and tells newcomers who is in', async () => {
    const { host, guests: [bob, cat], hostRoom } = room(2);
    hostRoom.onMessage('g0', { t: 'voice4', v: { k: 'join' } });
    expect(host.voice.getSnap().members).toEqual(['b']);
    expect(cat.voice.getSnap().members).toEqual(['b']);
    expect(bob.voice.getSnap().status).toBe('off');
    hostRoom.onLeave('g0');
    expect(host.voice.getSnap().members).toEqual([]);
    expect(cat.voice.getSnap().members).toEqual([]);
  });
});
