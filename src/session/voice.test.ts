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

const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

function side(host: boolean) {
  const track = { enabled: true, stopped: false, stop: () => void (track.stopped = true) };
  const s = {
    track,
    pcs: [] as FakePc[],
    sent: [] as VoiceMsg[],
    muted: false,
    micFails: null as string | null,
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
      const pc = new FakePc();
      s.pcs.push(pc);
      return pc as unknown as RTCPeerConnection;
    },
    speaker: () => () => {},
  };
  s.call = new VoiceCall(host, (m) => (s.sent.push(m), s.out(m)), () => s.muted, deps);
  return s;
}

function pair() {
  const host = side(true);
  const guest = side(false);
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
