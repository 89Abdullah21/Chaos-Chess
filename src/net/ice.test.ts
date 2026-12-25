import { describe, expect, it } from 'vitest';
import { cleanIce, iceConfig, refreshIce } from './ice';

describe('connection servers', () => {
  it('reads a list given bare or wrapped', () => {
    const turn = { urls: ['turn:turn.example.com:3478?transport=udp', 'turns:turn.example.com:443?transport=tcp'], username: 'u', credential: 'p' };
    const stun = { urls: 'stun:stun.example.com:3478' };
    const want = [{ urls: ['stun:stun.example.com:3478'] }, turn];
    expect(cleanIce([stun, turn])).toEqual(want);
    expect(cleanIce({ iceServers: [stun, turn] })).toEqual(want);
  });

  it('drops what a browser would choke on', () => {
    expect(cleanIce(null)).toEqual([]);
    expect(cleanIce('<!doctype html>')).toEqual([]);
    expect(cleanIce({ iceServers: 'turn:x' })).toEqual([]);
    expect(
      cleanIce([
        null,
        7,
        { urls: 'https://example.com' },
        { urls: ['javascript:alert(1)', 'turn:ok.example.com'], username: 'u', credential: 5 },
        { urls: ['turn:nologin.example.com', 'stun:ok.example.com'] },
        { urls: 'turn:has space.example.com' },
        { urls: 'turn:' + 'a'.repeat(300) },
        { urls: ['turn:t.example.com:53?transport=udp', 'turn:t.example.com:53', 'turn:t.example.com:5349?transport=tcp'], username: 'u', credential: 'p' },
      ]),
    ).toEqual([{ urls: ['stun:ok.example.com'] }, { urls: ['turn:t.example.com:5349?transport=tcp'], username: 'u', credential: 'p' }]);
    expect(cleanIce(Array.from({ length: 50 }, () => ({ urls: 'stun:s.example.com' })))).toHaveLength(8);
  });

  it('always offers the built-in servers, and does not ask for more outside a browser', async () => {
    await refreshIce();
    const urls = iceConfig().iceServers!.flatMap((s) => s.urls);
    expect(urls.length).toBeGreaterThan(0);
    expect(urls.every((u) => u.startsWith('stun:'))).toBe(true);
  });
});
