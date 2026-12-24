import { Store } from './store';

export interface ChatMsg {
  id: number;
  mine: boolean;
  text: string;
  /** Who wrote it, in rooms with more than two players. */
  by?: { color: string; name: string };
}

/** Longest message, in characters (an emoji counts as one or a few). */
export const CHAT_MAX = 200;
const KEEP = 200;

/**
 * Text that is safe to show: one line, no invisible control characters or
 * direction overrides, and a sensible length. Emojis pass through untouched.
 */
export function cleanChat(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const text = raw
    .slice(0, CHAT_MAX * 8)
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')
    .replace(/[\u202a-\u202e\u2066-\u2069\u200e\u200f\ufeff]/g, '')
    // A tall stack of accents would spill over neighbouring messages.
    .replace(/(\p{Mn}{4})\p{Mn}+/gu, '$1')
    .trim();
  return Array.from(text).slice(0, CHAT_MAX).join('').trim();
}

let nextId = 0;
export const addChat = (list: ChatMsg[], mine: boolean, text: string, by?: ChatMsg['by']): ChatMsg[] =>
  [...list, { id: ++nextId, mine, text, ...(by ? { by } : {}) }].slice(-KEEP);

/** Allows `max` messages in any `ms` milliseconds. */
export function limiter(max: number, ms: number, clock: () => number = Date.now) {
  let times: number[] = [];
  return () => {
    const now = clock();
    times = times.filter((t) => now - t < ms);
    if (times.length >= max) return false;
    times.push(now);
    return true;
  };
}

/** One to three emojis and nothing else, which the chat shows larger. */
export const isEmojiOnly = (text: string) =>
  /^(?:(?:\p{Extended_Pictographic}|\p{Regional_Indicator}{2})[\p{Emoji_Modifier}\u200d\ufe0f\p{Extended_Pictographic}]*\s*){1,3}$/u.test(text);

export interface RoomChatSnap {
  messages: ChatMsg[];
  unread: number;
  muted: boolean;
}

/** One player's view of a room's group chat. */
export class RoomChat extends Store<RoomChatSnap> {
  private maySend = limiter(6, 5000);
  private mayReceive = limiter(30, 5000);

  constructor(private deliver: (text: string) => void) {
    super({ messages: [], unread: 0, muted: false });
  }

  /** False when nothing was sent: empty, or too many in a row. */
  send(raw: string) {
    const text = cleanChat(raw);
    if (!text || !this.maySend()) return false;
    this.deliver(text);
    this.set({ messages: addChat(this.snap.messages, true, text) });
    return true;
  }

  receive(raw: unknown, by: { color: string; name: string }) {
    const text = cleanChat(raw);
    if (!text || this.snap.muted || !this.mayReceive()) return;
    this.set({ messages: addChat(this.snap.messages, false, text, by), unread: this.snap.unread + 1 });
  }

  read() {
    if (this.snap.unread) this.set({ unread: 0 });
  }

  mute(muted: boolean) {
    this.set({ muted });
  }
}
