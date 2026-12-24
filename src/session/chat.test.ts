import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../engine/engine';
import type { GuestRoom, HostRoom } from '../net/room';
import { CHAT_MAX, cleanChat, isEmojiOnly, limiter } from './chat';
import { GuestSession2, HostSession2 } from './session2';

const plain = { ...DEFAULT_SETTINGS, shrink: false, mines: false, sleeperAgent: false, secretQueen: false };

/** A host and guest wired straight to each other. */
function pair() {
  const guestRoom = { onMessage: (_m: unknown) => {}, onClose: () => {}, send: (m: unknown) => hostRoom.onMessage('g', structuredClone(m)), close() {} };
  const hostRoom = {
    code: 'ABC234',
    onJoin: (_id: string) => {},
    onLeave: (_id: string) => {},
    onMessage: (_id: string, _m: unknown) => {},
    send: (_id: string, m: unknown) => guestRoom.onMessage(structuredClone(m)),
    kick() {},
    close() {},
  };
  const host = new HostSession2(hostRoom as unknown as HostRoom, plain, 'Ann');
  hostRoom.onJoin('g');
  const guest = new GuestSession2(guestRoom as unknown as GuestRoom, plain, 'Ann', 'ABC234');
  return { host, guest, hostRoom, guestRoom };
}
const texts = (s: HostSession2 | GuestSession2) => s.getSnap().chat.map((m) => `${m.mine ? 'me' : 'them'}: ${m.text}`);

describe('chat text', () => {
  it('keeps emojis whole, including joined ones and flags', () => {
    for (const e of ['😀', '👍🏽', '👨‍👩‍👧', '🇵🇰', '❤️', '🕵️']) {
      expect(cleanChat(`hi ${e}`)).toBe(`hi ${e}`);
      expect(isEmojiOnly(e)).toBe(true);
    }
    expect(isEmojiOnly('gg 😀')).toBe(false);
    expect(isEmojiOnly('123')).toBe(false);
  });

  it('strips hidden characters, joins lines and limits the length', () => {
    expect(cleanChat('  a\n\nb\u0000\u202ec ')).toBe('a b c');
    expect(Array.from(cleanChat('😀'.repeat(5000)))).toHaveLength(CHAT_MAX);
    for (const junk of [null, 7, {}, [], '   ', '\u200e']) expect(cleanChat(junk)).toBe('');
  });

  it('limits how fast messages go, then recovers', () => {
    let now = 0;
    const ok = limiter(2, 1000, () => now);
    expect([ok(), ok(), ok()]).toEqual([true, true, false]);
    now = 1000;
    expect(ok()).toBe(true);
  });
});

describe('chat between two players', () => {
  it('goes both ways and counts unread messages', () => {
    const { host, guest } = pair();
    expect(host.sendChat('good luck 🍀')).toBe(true);
    guest.sendChat('you too');
    expect(texts(host)).toEqual(['me: good luck 🍀', 'them: you too']);
    expect(texts(guest)).toEqual(['them: good luck 🍀', 'me: you too']);
    expect(guest.getSnap().unread).toBe(1);
    guest.readChat();
    expect(guest.getSnap().unread).toBe(0);
  });

  it('mutes, ignores junk and floods, and never sends blanks', () => {
    const { host, guest, hostRoom } = pair();
    expect(guest.sendChat('   ')).toBe(false);
    hostRoom.onMessage('stranger', { t: 'chat', text: 'not in this game' });
    hostRoom.onMessage('g', { t: 'chat' });
    hostRoom.onMessage('g', { t: 'chat', text: { a: 1 } });
    expect(texts(host)).toEqual([]);
    host.muteChat(true);
    guest.sendChat('hello?');
    expect(texts(host)).toEqual([]);
    host.muteChat(false);
    for (let i = 0; i < 100; i++) hostRoom.onMessage('g', { t: 'chat', text: `spam ${i}` });
    expect(texts(host)).toHaveLength(10);
  });

  it('does not show one guest’s chat to the next', () => {
    const { host, guest, hostRoom } = pair();
    guest.sendChat('bye');
    hostRoom.onLeave('g');
    expect(host.getSnap()).toMatchObject({ chat: [], unread: 0 });
    expect(host.sendChat('anyone?')).toBe(false);
  });
});
