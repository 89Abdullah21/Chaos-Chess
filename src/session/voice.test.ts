import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VoiceCall, type VoiceMsg } from './voice';
import type { VoiceDeps } from './voiceLink';

class FakePc {
  connectionState = 'new';
  remoteDescription: unknown = null;
  onconnectionstatechange: (() => void) | null = null;
  onicecandidate: ((e: unknown) => void) | null = null;
  ontrack = null;
  closed = false;
  added: unknown[] = [];
  /** What was put into it: a microphone, or only a request to listen. */
  has: string[] = [];
  addTrack() {
    this.has.push('mic');
  }
  addTransceiver(_kind: string, o: { direction: string }) {
    this.has.push(o.direction);
  }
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
  speakerOn = true;
  constructor(public stream: unknown = null) {}
  mic(stream: unknown) {
    this.stream = stream;
  }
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

const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

function side(host: boolean, withRelay = false) {
  const track = { enabled: true, stopped: false, stop: () => void (track.stopped = true), onended: null as (() => void) | null };
  const s = {
    track,
    pcs: [] as FakePc[],
    relays: [] as FakeRelay[],
    sent: [] as VoiceMsg[],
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
      track.enabled = true;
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
      relay: (me: number, seats: number, stream: MediaStream | null) => {
        expect([me, seats]).toEqual([host ? 0 : 1, 2]);
        const r = new FakeRelay(stream);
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
  s.call = new VoiceCall(host, (m) => (s.sent.push(m), s.out(m)), deps);
  return s;
}

function pair(withRelay = false) {
  const host = side(true, withRelay);
  const guest = side(false, withRelay);
  host.out = (m) => guest.call.receive(structuredClone(m));
  guest.out = (m) => host.call.receive(structuredClone(m));
  return { host, guest };
}

/** Both games have started, and the browsers have swapped their set-up messages. */
async function started(withRelay = false, change: (p: ReturnType<typeof pair>) => void = () => {}) {
  const p = pair(withRelay);
  change(p);
  await p.host.call.start();
  await p.guest.call.start();
  await flush();
  return { ...p, sides: [p.host, p.guest] };
}
const last = <T,>(list: T[]) => list[list.length - 1];
/** The other player's voice arrives over the direct route. */
const soundArrives = (pc: FakePc) => (pc.ontrack as unknown as (e: unknown) => void)({ track: { kind: 'audio' }, streams: [{}] });

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('voice between two players', () => {
  it.each([true, false])('starts by itself with the game, with nothing to answer (host first: %s)', async (hostFirst) => {
    const { host, guest } = pair();
    const [a, b] = hostFirst ? [host, guest] : [guest, host];
    await a.call.start();
    expect([a.status(), b.status()]).toEqual(['waiting', 'off']);
    await b.call.start();
    await flush();
    expect(host.sent.filter((m) => m.k === 'sdp')).toMatchObject([{ type: 'offer' }]);
    expect(guest.sent.filter((m) => m.k === 'sdp')).toMatchObject([{ type: 'answer' }]);
    expect([a.status(), b.status()]).toEqual(['connecting', 'connecting']);
    for (const s of [a, b]) s.pcs[0].becomes('connected');
    expect([a.status(), b.status()]).toEqual(['live', 'live']);
    expect([a.track.enabled, b.track.enabled]).toEqual([true, true]);
  });

  it('connects when both start at the same moment', async () => {
    const { host, guest } = pair();
    await Promise.all([host.call.start(), guest.call.start()]);
    await flush();
    expect([host.status(), guest.status()]).toEqual(['connecting', 'connecting']);
    expect([host.pcs.length, guest.pcs.length]).toEqual([1, 1]);
    expect(guest.pcs[0].remoteDescription).toBeTruthy();
  });

  it('waits as long as it takes for the other player, and is not disturbed by a rematch', async () => {
    const { host, guest } = pair();
    await host.call.start();
    vi.advanceTimersByTime(600_000);
    expect(host.status()).toBe('waiting');
    await guest.call.start();
    await flush();
    for (const s of [host, guest]) s.pcs[0].becomes('connected');
    host.call.setMic(false);
    await host.call.start();
    await guest.call.start();
    expect([host.status(), guest.status(), host.pcs.length, host.call.getSnap().micOn]).toEqual(['live', 'live', 1, false]);
  });

  it('lets a player mute themselves, and turn off the speaker, without ending anything', async () => {
    const { host, guest, sides } = await started();
    sides.forEach((s) => (soundArrives(s.pcs[0]), s.pcs[0].becomes('connected')));
    expect([host.playing, guest.playing]).toEqual([1, 1]);
    await host.call.setMic(false);
    expect([host.track.enabled, guest.track.enabled]).toEqual([false, true]);
    guest.call.setSpeaker(false);
    // Only the guest's own speaker goes quiet.
    expect([host.playing, guest.playing]).toEqual([1, 0]);
    expect([host.call.getSnap(), guest.call.getSnap()]).toMatchObject([
      { status: 'live', micOn: false, speakerOn: true },
      { status: 'live', micOn: true, speakerOn: false },
    ]);
    await host.call.setMic(true);
    guest.call.setSpeaker(true);
    expect([host.track.enabled, guest.playing]).toEqual([true, 1]);
    expect([host.track.stopped, guest.track.stopped, host.pcs.length]).toEqual([false, false, 1]);
  });

  it('keeps to the switches when the connection has to be made again', async () => {
    const { host, guest, sides } = await started();
    await host.call.setMic(false);
    host.call.setSpeaker(false);
    vi.advanceTimersByTime(23_000);
    await flush();
    expect([host.pcs.length, guest.pcs.length]).toEqual([2, 2]);
    sides.forEach((s) => (soundArrives(last(s.pcs)), last(s.pcs).becomes('connected')));
    expect(host.call.getSnap()).toMatchObject({ status: 'live', micOn: false, speakerOn: false });
    expect([host.track.enabled, host.playing, guest.playing]).toEqual([false, 0, 1]);
  });

  it('respects a mute pressed while the browser is still asking for the microphone', async () => {
    const { host } = pair();
    const opening = host.call.start();
    expect(host.status()).toBe('opening');
    await host.call.setMic(false);
    await opening;
    expect([host.track.enabled, host.call.getSnap().micOn]).toEqual([false, false]);
  });

  it('lets a player without a microphone listen, and talk once they allow it', async () => {
    const { host, guest, sides } = await started(true, ({ host }) => (host.micFails = 'NotAllowedError'));
    expect(host.call.getSnap()).toMatchObject({ status: 'connecting', micOn: false, note: expect.stringContaining('blocked') });
    // The offer still asks for the guest's voice.
    expect([host.pcs[0].has, guest.pcs[0].has, host.relays[0].stream]).toEqual([['recvonly'], ['mic'], null]);
    sides.forEach((s) => s.pcs[0].becomes('connected'));
    expect([host.status(), guest.status()]).toEqual(['live', 'live']);
    // Still blocked: says so again, and nothing else changes.
    await host.call.setMic(true);
    expect(host.call.getSnap()).toMatchObject({ status: 'live', micOn: false, note: expect.stringContaining('blocked') });
    // Allowed: both connect afresh, this time with a microphone at each end.
    host.micFails = null;
    await host.call.setMic(true);
    await flush();
    expect(host.call.getSnap()).toMatchObject({ micOn: true, note: null });
    expect([host.pcs.length, guest.pcs.length, last(host.pcs).has, guest.pcs[0].closed]).toEqual([2, 2, ['mic'], true]);
    expect(host.relays[0].stream).toBeTruthy();
    expect([last(host.pcs), last(guest.pcs)].every((p) => p.remoteDescription)).toBe(true);
    sides.forEach((s) => last(s.pcs).becomes('connected'));
    expect([host.status(), guest.status()]).toEqual(['live', 'live']);
  });

  it('notices when the microphone is unplugged, and picks it up again', async () => {
    const { host } = await started();
    host.track.onended!();
    expect(host.call.getSnap()).toMatchObject({ micOn: false, note: expect.stringContaining('disconnected') });
    await host.call.setMic(true);
    expect(host.call.getSnap()).toMatchObject({ micOn: true, note: null });
  });

  it('keeps trying when the browsers cannot reach each other', async () => {
    const { host, guest, sides } = await started();
    vi.advanceTimersByTime(21_000);
    expect(host.call.getSnap()).toMatchObject({ status: 'connecting', trouble: true });
    expect(host.track.stopped).toBe(false);
    for (let i = 0; i < 6; i++) {
      vi.advanceTimersByTime(42_000);
      await flush();
    }
    // One connection open at a time, and both sides on the same attempt.
    for (const s of sides) expect(s.pcs.filter((p) => !p.closed).length).toBeLessThanOrEqual(1);
    expect(host.pcs.length).toBeGreaterThan(4);
    while (last(host.pcs).closed || last(guest.pcs).closed) {
      vi.advanceTimersByTime(1000);
      await flush();
    }
    expect([last(host.pcs), last(guest.pcs)].every((p) => p.remoteDescription)).toBe(true);
    sides.forEach((s) => last(s.pcs).becomes('connected'));
    expect(sides.map((s) => s.call.getSnap())).toMatchObject([{ status: 'live', trouble: false }, { status: 'live', trouble: false }]);
  });

  it('follows the other side when only that side has started afresh, and ignores what is left of the old attempt', async () => {
    const { host, guest } = await started();
    guest.call.receive({ k: 'again', n: 2 });
    await flush();
    expect([guest.pcs.length, guest.pcs[0].closed]).toEqual([2, true]);
    // The host was told, and has moved on as well.
    expect([host.pcs.length, last(guest.pcs).remoteDescription !== null]).toEqual([2, true]);
    guest.call.receive({ k: 'ice', c: { candidate: 'old' }, n: 1 });
    await flush();
    expect(last(guest.pcs).added).toEqual([]);
    // Asking for a fresh start over and over does not work for ever.
    for (let n = 3; n < 200; n++) guest.call.receive({ k: 'again', n });
    expect(guest.pcs.length).toBeLessThan(30);
  });

  it('lets go of the microphone when the player leaves, and waits quietly when the other one does', async () => {
    const { host, guest, sides } = await started();
    sides.forEach((s) => s.pcs[0].becomes('connected'));
    guest.call.leave();
    expect([guest.status(), guest.track.stopped, guest.pcs[0].closed]).toEqual(['off', true, true]);
    expect([host.status(), host.pcs[0].closed]).toEqual(['waiting', true]);
    // Then the game connection goes too.
    host.call.drop();
    expect([host.status(), host.track.stopped]).toEqual(['off', true]);
  });

  it('never keeps a microphone that is allowed only after the player has left', async () => {
    const { host } = pair();
    const opening = host.call.start();
    host.call.close();
    await opening;
    await flush();
    expect([host.status(), host.track.stopped, host.sent]).toEqual(['off', true, []]);
  });

  it('sends the addresses it finds together, and takes in what it is sent whenever that comes', async () => {
    const { host, guest } = await started();
    const found = (name: string) => host.pcs[0].onicecandidate!({ candidate: { toJSON: () => ({ candidate: name }) } });
    ['a', 'b', 'c'].forEach(found);
    host.pcs[0].onicecandidate!({ candidate: null });
    vi.advanceTimersByTime(300);
    await flush();
    found('d');
    vi.advanceTimersByTime(300);
    await flush();
    expect(host.sent.filter((m) => m.k === 'ice')).toHaveLength(2);
    expect(guest.pcs[0].added).toEqual(['a', 'b', 'c', 'd'].map((candidate) => ({ candidate })));
  });

  it('ignores junk', async () => {
    const { guest } = await started();
    guest.out = () => {};
    const junk = [null, 5, {}, { k: 'sdp' }, { k: 'ice', c: null }, { k: 'ice', c: [null, 4] }, { k: 'sdp', type: 'offer', sdp: 9 }, { k: 'again', n: 'x' }, { k: 'again', n: 1e300 }, { k: 'again', n: -1 }, { k: 'bye' }];
    for (const m of junk) expect(() => guest.call.receive(m)).not.toThrow();
    await flush();
    expect([guest.status(), guest.pcs.length]).toEqual(['connecting', 1]);
  });

  it('does not start where there is no browser', async () => {
    const call = new VoiceCall(true, () => {});
    await call.start();
    expect(call.getSnap().status).toBe('off');
  });
});

describe('voice with a relay to fall back on', () => {
  /** Both in, with each side's relay link and direct connection to hand. */
  async function linked() {
    const c = await started(true);
    const links = c.sides.map((s) => s.relays[0].peers[0]);
    const pcs = c.sides.map((s) => s.pcs[0]);
    const snaps = () => c.sides.map((s) => s.call.getSnap());
    const paths = () => snaps().map((s) => s.path);
    const relayUp = (up: boolean) => c.sides.forEach((s) => last(s.relays[0].peers).up(up));
    return { ...c, links, pcs, snaps, paths, relayUp };
  }
  const vias = (s: ReturnType<typeof side>) => s.sent.filter((m) => m.k === 'via').map((m) => (m as { relay: boolean }).relay);

  it('talks through the relay when the browsers cannot connect directly', async () => {
    const c = await linked();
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
    // The speaker switch covers this route as well.
    c.host.call.setSpeaker(false);
    expect(c.sides.map((s) => s.relays[0].speakerOn)).toEqual([false, true]);
    c.host.call.leave();
    expect([c.host.relays[0].closed, ...c.links.map((l) => l.closed)]).toEqual([true, true, true]);
  });

  it('never touches the relay when the direct route comes up in time', async () => {
    const c = await linked();
    c.relayUp(true);
    c.pcs.forEach((p) => p.becomes('connected'));
    vi.advanceTimersByTime(30_000);
    expect(c.paths()).toEqual(['direct', 'direct']);
    expect(c.links.map((l) => l.used)).toEqual([false, false]);
    expect([vias(c.host), vias(c.guest)]).toEqual([[], []]);
  });

  it('moves to the direct route when that comes up late, and back if it drops for either side', async () => {
    const c = await linked();
    c.pcs.forEach(soundArrives);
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

  it('rides out a break, however long, and carries on by itself', async () => {
    const c = await linked();
    c.pcs.forEach((p) => p.becomes('failed'));
    c.relayUp(true);
    expect(c.paths()).toEqual(['relay', 'relay']);
    c.relayUp(false);
    expect(c.snaps()).toMatchObject([{ status: 'connecting', path: null }, { status: 'connecting', path: null }]);
    vi.advanceTimersByTime(8000);
    c.relayUp(true);
    expect(c.sides.map((s) => s.status())).toEqual(['live', 'live']);
    expect(c.host.pcs).toHaveLength(1);
    // Too long for the same connection: a fresh one is made, and works.
    c.relayUp(false);
    vi.advanceTimersByTime(23_000);
    await flush();
    expect(c.sides.map((s) => s.pcs.length)).toEqual([2, 2]);
    expect(c.links.map((l) => l.closed)).toEqual([true, true]);
    c.relayUp(true);
    vi.advanceTimersByTime(2600);
    expect(c.snaps()).toMatchObject([{ status: 'live', path: 'relay', trouble: false }, { status: 'live', path: 'relay', trouble: false }]);
  });

  it('keeps the relay ready until the game starts, and lets go of it when the game is over', async () => {
    const { host, guest } = pair(true);
    const ready = () => [host.ready, guest.ready];
    // Ready as soon as there is a room.
    expect(ready()).toEqual([1, 1]);
    // Voice takes the connection over.
    await host.call.start();
    expect(ready()).toEqual([0, 1]);
    guest.micFails = 'NotAllowedError';
    await guest.call.start();
    expect(ready()).toEqual([0, 0]);
    // The guest leaves the room; another friend may come.
    host.call.drop();
    expect(ready()).toEqual([1, 0]);
    // The game is over: nothing is left open, and voice cannot start.
    host.call.close();
    guest.call.close();
    expect(ready()).toEqual([0, 0]);
    await host.call.start();
    expect([host.status(), ...ready()]).toEqual(['off', 0, 0]);
  });

  it('uses the relay when a browser cannot make direct connections at all', async () => {
    const { guest, sides } = await started(true, ({ guest }) => (guest.noDirect = true));
    expect(guest.pcs).toEqual([]);
    expect(sides.map((s) => s.status())).toEqual(['connecting', 'connecting']);
    // No head start to wait for: the guest has already said it has no direct route.
    sides.forEach((s) => s.relays[0].peers[0].up(true));
    expect(sides.map((s) => s.call.getSnap())).toMatchObject([{ status: 'live', path: 'relay' }, { status: 'live', path: 'relay' }]);
  });

  it('says so, without trying in a frenzy, when a browser has neither route', async () => {
    const { host, guest, sides } = await started(false, ({ guest }) => (guest.noDirect = true));
    for (let i = 0; i < 60; i++) {
      vi.advanceTimersByTime(1000);
      await flush();
    }
    expect(guest.call.getSnap()).toMatchObject({ status: 'connecting', trouble: true });
    expect(sides.every((s) => s.status() === 'connecting')).toBe(true);
    expect(host.pcs.length).toBeLessThan(8);
  });

  it('follows the direct route in an older browser too', async () => {
    const { host, guest, sides } = await started(true, ({ host, guest }) => (host.old = guest.old = true));
    const route = (s: ReturnType<typeof side>, state: string) => {
      const pc = s.pcs[0] as unknown as { iceConnectionState: string; oniceconnectionstatechange: () => void };
      pc.iceConnectionState = state;
      pc.oniceconnectionstatechange();
    };
    route(host, 'connected');
    route(guest, 'completed');
    expect(sides.map((s) => s.call.getSnap().path)).toEqual(['direct', 'direct']);
    sides.forEach((s) => s.relays[0].peers[0].up(true));
    route(guest, 'failed');
    expect(sides.map((s) => s.call.getSnap())).toMatchObject([{ status: 'live', path: 'relay' }, { status: 'live', path: 'relay' }]);
  });

  it('passes the relay its set-up messages, and works with a player whose browser has no relay', async () => {
    const host = side(true, true);
    const guest = side(false);
    host.out = (m) => guest.call.receive(structuredClone(m));
    guest.out = (m) => host.call.receive(structuredClone(m));
    await host.call.start();
    await guest.call.start();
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
