import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VoiceCall, type VoiceMsg } from './voice';
import type { VoiceDeps } from './voiceLink';

class FakePc {
  connectionState = 'new';
  remoteDescription: unknown = null;
  onconnectionstatechange: (() => void) | null = null;
  onicecandidate = null;
  ontrack = null;
  closed = false;
  added: unknown[] = [];
  addTrack() {}
  createOffer = async () => ({ type: 'offer', sdp: 'offer-sdp' });
  createAnswer = async () => ({ type: 'answer', sdp: 'answer-sdp' });
  setLocalDescription = async () => {};
  setRemoteDescription = async (d: unknown) => void (this.remoteDescription = d);
  addIceCandidate = async (c: unknown) => void this.added.push(c);
  close() {
    this.closed = true;
  }
  becomes(state: string) {
    this.connectionState = state;
    this.onconnectionstatechange?.();
  }
}

/** Stands in for the relay: the test says when the two can hear each other through it. */
class FakeRelay {
  closed = false;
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

const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

function side(host: boolean, withRelay = false) {
  const track = { enabled: true, stopped: false, stop: () => void (track.stopped = true) };
  const s = {
    track,
    pcs: [] as FakePc[],
    relays: [] as FakeRelay[],
    sent: [] as VoiceMsg[],
    muted: false,
    micFails: null as string | null,
    /** This browser cannot make direct connections at all. */
    noDirect: false,
    /** An older browser, which only reports the state of the route. */
    old: false,
    /** How many direct voices are being played. */
    playing: 0,
    /** Relay connections being kept ready for a call that has not started, and how many were ever asked for. */
    ready: 0,
    readied: 0,
    out: (_m: VoiceMsg) => {},
    call: null as unknown as VoiceCall,
    status: () => s.call.getSnap().status,
  };
  const deps: VoiceDeps = {
    mic: async () => {
      if (s.micFails) throw new DOMException('', s.micFails);
      track.stopped = false;
      return { getTracks: () => [track], getAudioTracks: () => [track] } as unknown as MediaStream;
    },
    connect: () => {
      if (s.noDirect) throw new Error('WebRTC is switched off');
      const pc = new FakePc();
      if (s.old) Object.assign(pc, { connectionState: undefined, iceConnectionState: 'new' });
      s.pcs.push(pc);
      return pc as unknown as RTCPeerConnection;
    },
    speaker: () => {
      s.playing++;
      return () => void s.playing--;
    },
    ...(withRelay && {
      relay: (me: number, seats: number) => {
        expect([me, seats]).toEqual([host ? 0 : 1, 2]);
        const r = new FakeRelay();
        s.relays.push(r);
        return r;
      },
      prepare: (me: number, seats: number) => {
        expect([me, seats]).toEqual([host ? 0 : 1, 2]);
        s.ready++;
        s.readied++;
        let done = false;
        return () => {
          if (!done) s.ready--;
          done = true;
        };
      },
    }),
  };
  s.call = new VoiceCall(host, (m) => (s.sent.push(m), s.out(m)), () => s.muted, deps);
  return s;
}

function pair(withRelay = false) {
  const host = side(true, withRelay);
  const guest = side(false, withRelay);
  host.out = (m) => guest.call.receive(structuredClone(m));
  guest.out = (m) => host.call.receive(structuredClone(m));
  return { host, guest };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('voice calls', () => {
  it.each([true, false])('rings, connects and hangs up (host calls: %s)', async (hostCalls) => {
    const { host, guest } = pair();
    const [a, b] = hostCalls ? [host, guest] : [guest, host];
    await a.call.join();
    expect([a.status(), b.status()]).toEqual(['calling', 'incoming']);
    expect(b.pcs).toHaveLength(0);
    await b.call.join();
    await flush();
    expect(host.sent.filter((m) => m.k === 'sdp')).toMatchObject([{ type: 'offer' }]);
    expect(guest.sent.filter((m) => m.k === 'sdp')).toMatchObject([{ type: 'answer' }]);
    for (const s of [a, b]) s.pcs[0].becomes('connected');
    expect([a.status(), b.status()]).toEqual(['live', 'live']);
    a.call.setMic(false);
    expect([a.track.enabled, b.track.enabled]).toEqual([false, true]);
    b.call.leave();
    expect([a.status(), b.status()]).toEqual(['off', 'off']);
    for (const s of [a, b]) expect([s.track.stopped, s.pcs[0].closed]).toEqual([true, true]);
  });

  it('connects when both call at the same moment', async () => {
    const { host, guest } = pair();
    await Promise.all([host.call.join(), guest.call.join()]);
    await flush();
    expect([host.status(), guest.status()]).toEqual(['connecting', 'connecting']);
    expect(host.pcs).toHaveLength(1);
    expect(guest.pcs[0].remoteDescription).toBeTruthy();
  });

  it('never opens the microphone for a declined, unanswered or muted call', async () => {
    const { host, guest } = pair();
    await host.call.join();
    guest.call.leave();
    expect([host.status(), guest.status(), host.track.stopped]).toEqual(['off', 'off', true]);
    await host.call.join();
    vi.advanceTimersByTime(41_000);
    expect([host.status(), guest.status()]).toEqual(['off', 'off']);
    guest.muted = true;
    await host.call.join();
    expect([host.status(), guest.status()]).toEqual(['off', 'off']);
    expect(guest.pcs).toHaveLength(0);
  });

  it('settles when a cancel crosses with an answer', async () => {
    const { host, guest } = pair();
    await host.call.join();
    const late: VoiceMsg[] = [];
    guest.out = (m) => late.push(structuredClone(m));
    const toGuest: VoiceMsg[] = [];
    host.out = (m) => toGuest.push(structuredClone(m));
    await guest.call.join();
    host.call.leave();
    for (let i = 0; i < 6; i++) {
      late.splice(0).forEach((m) => host.call.receive(m));
      toGuest.splice(0).forEach((m) => guest.call.receive(m));
    }
    expect([host.status(), guest.status()]).toEqual(['off', 'off']);
  });

  it('explains a blocked microphone and lets the player try again', async () => {
    const { host, guest } = pair();
    await host.call.join();
    guest.micFails = 'NotAllowedError';
    await guest.call.join();
    expect(guest.call.getSnap()).toMatchObject({ status: 'incoming', note: expect.stringContaining('blocked') });
    guest.micFails = null;
    await guest.call.join();
    expect(guest.status()).toBe('connecting');
  });

  it('gives up if the browsers cannot reach each other, and ends when the opponent goes', async () => {
    const { host, guest } = pair();
    await host.call.join();
    await guest.call.join();
    vi.advanceTimersByTime(21_000);
    expect(host.call.getSnap()).toMatchObject({ status: 'off', note: expect.stringContaining('connect') });
    expect(host.track.stopped).toBe(true);
    await guest.call.join();
    guest.call.drop();
    expect([guest.status(), guest.track.stopped]).toEqual(['off', true]);
  });

  it('ignores junk, and stops a caller who rings over and over', async () => {
    const { guest } = pair();
    guest.out = () => {};
    for (const m of [null, 5, {}, { k: 'sdp' }, { k: 'ice', c: null }, { k: 'sdp', type: 'offer', sdp: 9 }]) expect(() => guest.call.receive(m)).not.toThrow();
    expect(guest.status()).toBe('off');
    let rings = 0;
    for (let i = 0; i < 30; i++) {
      guest.call.receive({ k: 'join' });
      if (guest.status() === 'incoming') rings++;
      guest.call.receive({ k: 'leave' });
    }
    expect(rings).toBe(5);
  });
});

describe('voice calls with a relay to fall back on', () => {
  /** Both in the call, with each side's relay link and direct connection to hand. */
  async function started() {
    const { host, guest } = pair(true);
    await host.call.join();
    await guest.call.join();
    await flush();
    const sides = [host, guest];
    const links = sides.map((s) => s.relays[0].peers[0]);
    const pcs = sides.map((s) => s.pcs[0]);
    const snaps = () => sides.map((s) => s.call.getSnap());
    const paths = () => snaps().map((s) => s.path);
    const relayUp = (up: boolean) => links.forEach((l) => l.up(up));
    return { host, guest, sides, links, pcs, snaps, paths, relayUp };
  }
  const vias = (s: ReturnType<typeof side>) => s.sent.filter((m) => m.k === 'via').map((m) => (m as { relay: boolean }).relay);

  it('talks through the relay when the browsers cannot connect directly', async () => {
    const c = await started();
    expect(c.links.map((l) => l.id)).toEqual([1, 0]);
    c.relayUp(true);
    // The direct route gets a short head start first.
    expect(c.sides.map((s) => s.status())).toEqual(['connecting', 'connecting']);
    vi.advanceTimersByTime(2600);
    expect(c.snaps()).toMatchObject([{ status: 'live', path: 'relay' }, { status: 'live', path: 'relay' }]);
    expect(c.links.map((l) => l.used)).toEqual([true, true]);
    // The direct attempt failing later changes nothing.
    c.pcs.forEach((p) => p.becomes('failed'));
    vi.advanceTimersByTime(60_000);
    expect(c.snaps()).toMatchObject([{ status: 'live', path: 'relay' }, { status: 'live', path: 'relay' }]);
    c.host.call.leave();
    expect(c.sides.map((s) => [s.status(), s.relays[0].closed, s.relays[0].peers[0].closed])).toEqual([['off', true, true], ['off', true, true]]);
  });

  it('never touches the relay when the direct route comes up in time', async () => {
    const c = await started();
    c.relayUp(true);
    c.pcs.forEach((p) => p.becomes('connected'));
    vi.advanceTimersByTime(30_000);
    expect(c.paths()).toEqual(['direct', 'direct']);
    expect(c.links.map((l) => l.used)).toEqual([false, false]);
    expect([vias(c.host), vias(c.guest)]).toEqual([[], []]);
  });

  it('moves to the direct route when that comes up late, and back if it drops for either side', async () => {
    const c = await started();
    const ontrack = (pc: FakePc) => (pc.ontrack as unknown as (e: unknown) => void)({ track: { kind: 'audio' }, streams: [{}] });
    c.pcs.forEach(ontrack);
    c.relayUp(true);
    vi.advanceTimersByTime(2600);
    expect(c.paths()).toEqual(['relay', 'relay']);
    expect(c.sides.map((s) => s.playing)).toEqual([0, 0]);
    // One side connecting is not enough: both must be able to use the direct route.
    c.pcs[0].becomes('connected');
    expect(c.paths()).toEqual(['relay', 'relay']);
    c.pcs[1].becomes('connected');
    expect(c.paths()).toEqual(['direct', 'direct']);
    expect(c.links.map((l) => l.used)).toEqual([false, false]);
    expect(c.sides.map((s) => s.playing)).toEqual([1, 1]);
    // The guest's connection stalls; the host's still looks fine, but both switch.
    c.pcs[1].becomes('disconnected');
    expect(c.paths()).toEqual(['relay', 'relay']);
    expect(c.sides.map((s) => s.playing)).toEqual([0, 0]);
    c.pcs[1].becomes('connected');
    expect(c.paths()).toEqual(['direct', 'direct']);
    expect(c.sides.map((s) => s.status())).toEqual(['live', 'live']);
  });

  it('ends the call when neither route works', async () => {
    const c = await started();
    c.pcs.forEach((p) => p.becomes('failed'));
    // The relay gets a good while to come up, longer than a direct-only call would wait.
    vi.advanceTimersByTime(29_000);
    expect(c.sides.map((s) => s.status())).toEqual(['connecting', 'connecting']);
    vi.advanceTimersByTime(2000);
    expect(c.host.call.getSnap()).toMatchObject({ status: 'off', note: expect.stringContaining('connect') });
    expect(c.guest.status()).toBe('off');
    expect(c.sides.map((s) => s.track.stopped)).toEqual([true, true]);
  });

  it('rides out a short break, and ends a call that stays without any route', async () => {
    const c = await started();
    c.pcs.forEach((p) => p.becomes('failed'));
    c.relayUp(true);
    expect(c.paths()).toEqual(['relay', 'relay']);
    c.relayUp(false);
    expect(c.snaps()).toMatchObject([{ status: 'live', path: null }, { status: 'live', path: null }]);
    vi.advanceTimersByTime(8000);
    c.relayUp(true);
    vi.advanceTimersByTime(60_000);
    expect(c.snaps()).toMatchObject([{ status: 'live', path: 'relay' }, { status: 'live', path: 'relay' }]);
    c.relayUp(false);
    vi.advanceTimersByTime(19_000);
    expect(c.sides.map((s) => s.status())).toEqual(['live', 'live']);
    vi.advanceTimersByTime(2000);
    expect(c.host.call.getSnap()).toMatchObject({ status: 'off', note: expect.stringContaining('cut off') });
    expect(c.guest.status()).toBe('off');
  });

  it('keeps the relay ready between calls, and lets go of it when the game is over', async () => {
    const { host, guest } = pair(true);
    const ready = () => [host.ready, guest.ready];
    // Ready from the start, long before anyone calls.
    expect(ready()).toEqual([1, 1]);
    // The caller's own relay takes its connection over.
    await host.call.join();
    expect([host.status(), guest.status(), ...ready()]).toEqual(['calling', 'incoming', 0, 1]);
    // Declined: ready again for the next call.
    guest.call.leave();
    expect([host.status(), guest.status(), ...ready()]).toEqual(['off', 'off', 1, 1]);
    await guest.call.join();
    await host.call.join();
    await flush();
    expect([host.status(), guest.status(), ...ready()]).toEqual(['connecting', 'connecting', 0, 0]);
    host.call.leave();
    expect(ready()).toEqual([1, 1]);
    // A microphone that will not open changes nothing.
    host.micFails = 'NotAllowedError';
    await host.call.join();
    expect(ready()).toEqual([1, 1]);
    host.micFails = null;
    // The game is over: nothing is left open, and no call can start.
    host.call.close();
    guest.call.close();
    expect(ready()).toEqual([0, 0]);
    await host.call.join();
    expect([host.status(), ...ready()]).toEqual(['off', 0, 0]);
    // One connection each to begin with, and a fresh one after every call that used one up.
    expect([host.readied, guest.readied]).toEqual([3, 2]);
  });

  it('recovers when a cancel crosses an answer and the caller rings again at once', async () => {
    // Messages take a moment each way, so the two sides can act on stale news.
    const host = side(true, true);
    const guest = side(false, true);
    const toGuest: VoiceMsg[] = [];
    const toHost: VoiceMsg[] = [];
    host.out = (m) => void toGuest.push(structuredClone(m));
    guest.out = (m) => void toHost.push(structuredClone(m));
    const deliver = async () => {
      for (let i = 0; i < 6 && (toGuest.length || toHost.length); i++) {
        for (const m of toGuest.splice(0)) guest.call.receive(m);
        for (const m of toHost.splice(0)) host.call.receive(m);
        await flush();
      }
    };
    await host.call.join();
    await deliver();
    expect(guest.status()).toBe('incoming');
    // The guest answers just as the host cancels, and the host then calls again before any of it arrives.
    await guest.call.join();
    host.call.leave();
    await host.call.join();
    await deliver();
    // The guest's phone rings afresh; answering gives a call that connects.
    expect([host.status(), guest.status()]).toEqual(['calling', 'incoming']);
    await guest.call.join();
    await deliver();
    expect([host.status(), guest.status()]).toEqual(['connecting', 'connecting']);
    [host, guest].forEach((s) => s.relays[s.relays.length - 1].peers.slice(-1)[0].up(true));
    vi.advanceTimersByTime(2000);
    await deliver();
    expect([host, guest].map((s) => s.call.getSnap())).toMatchObject([{ status: 'live', path: 'relay' }, { status: 'live', path: 'relay' }]);
    // Each side's link has the other's set-up messages: nothing from the abandoned attempt was mistaken for them.
    expect([host, guest].map((s) => s.pcs[s.pcs.length - 1].remoteDescription !== null)).toEqual([true, true]);
  });

  it('uses the relay when a browser cannot make direct connections at all', async () => {
    const { host, guest } = pair(true);
    guest.noDirect = true;
    await host.call.join();
    await guest.call.join();
    await flush();
    expect(guest.pcs).toEqual([]);
    expect([host.status(), guest.status()]).toEqual(['connecting', 'connecting']);
    // No head start to wait for: the guest has already said it has no direct route.
    [host, guest].forEach((s) => s.relays[0].peers[0].up(true));
    expect([host, guest].map((s) => s.call.getSnap())).toMatchObject([{ status: 'live', path: 'relay' }, { status: 'live', path: 'relay' }]);
    guest.call.leave();
    expect([host.status(), guest.status()]).toEqual(['off', 'off']);
  });

  it('ends the call when a browser has neither route', async () => {
    const { host, guest } = pair();
    guest.noDirect = true;
    await host.call.join();
    await guest.call.join();
    await flush();
    expect(guest.call.getSnap()).toMatchObject({ status: 'off', note: expect.stringContaining('connect') });
    expect(host.status()).toBe('off');
  });

  it('follows the direct route in an older browser too', async () => {
    const { host, guest } = pair(true);
    host.old = guest.old = true;
    await host.call.join();
    await guest.call.join();
    await flush();
    const route = (s: ReturnType<typeof side>, state: string) => {
      const pc = s.pcs[0] as unknown as { iceConnectionState: string; oniceconnectionstatechange: () => void };
      pc.iceConnectionState = state;
      pc.oniceconnectionstatechange();
    };
    route(host, 'connected');
    route(guest, 'completed');
    expect([host, guest].map((s) => s.call.getSnap().path)).toEqual(['direct', 'direct']);
    [host, guest].forEach((s) => s.relays[0].peers[0].up(true));
    route(guest, 'failed');
    expect([host, guest].map((s) => s.call.getSnap())).toMatchObject([{ status: 'live', path: 'relay' }, { status: 'live', path: 'relay' }]);
  });

  it('passes the relay its set-up messages, and works with a player whose browser has no relay', async () => {
    const host = side(true, true);
    const guest = side(false);
    host.out = (m) => guest.call.receive(structuredClone(m));
    guest.out = (m) => host.call.receive(structuredClone(m));
    await host.call.join();
    await guest.call.join();
    await flush();
    guest.call.receive({ k: 'rk', pub: 'x' });
    host.call.receive({ k: 'rk', pub: 'abc' });
    host.call.receive({ k: 'rs', id: 0, iv: 'i', box: 'b' });
    expect(host.relays[0].peers[0].got).toEqual([{ k: 'rk', pub: 'abc' }, { k: 'rs', id: 0, iv: 'i', box: 'b' }]);
    vi.advanceTimersByTime(3000);
    expect(vias(host)).toEqual([true]);
    for (const s of [host, guest]) s.pcs[0].becomes('connected');
    expect([host.call.getSnap().path, guest.call.getSnap().path]).toEqual(['direct', 'direct']);
  });
});
