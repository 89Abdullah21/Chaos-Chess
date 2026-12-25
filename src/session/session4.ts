import { think4, type Level } from '../ai/client';
import { NAMES, ORDER, createGame4, resign4, tryMove4, type P4, type State4 } from '../engine4/engine4';
import type { GuestMsg, HostMsg, Seat4 } from '../net/protocol';
import type { GuestRoom, HostRoom } from '../net/room';
import { RoomChat, cleanChat, limiter } from './chat';
import { GroupCall, VoiceHub } from './groupCall';
import { roomVoice } from './voiceLink';
import { GameStore } from './timeline';

export interface Snap4 {
  kind: 'local' | 'ai' | 'online';
  /** This screen's seat; null in same-screen games. */
  me: P4 | null;
  phase: 'lobby' | 'game';
  state: State4 | null;
  seats: Seat4[];
  thinking: boolean;
  level: Level;
  code: string | null;
  role: 'host' | 'guest' | null;
  connected: boolean;
  notice: string | null;
}

export interface Session4 extends GameStore<State4, Snap4> {
  move(from: number, to: number): void;
  resign(): void;
  start?(): void;
  /** Online only: the host starts another game; a guest asks the host for one. */
  requestRematch?(): void;
  /** Online only. Lasts through the lobby, the game and rematches. */
  chat?: RoomChat;
  /** Online only. Starts with the game and lasts through rematches. */
  voice?: GroupCall;
  leave(): void;
}

const COMPUTER = 'Computer';

/* What a host sends is checked before the screen draws it. */
const isRec = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null;
const isP4 = (x: unknown): x is P4 => typeof x === 'string' && (ORDER as string[]).includes(x);
const isSeats = (x: unknown): x is Seat4[] =>
  Array.isArray(x) && x.length === 4 && x.every((s, i) => isRec(s) && s.color === ORDER[i]);
const cleanSeat = (s: Seat4): Seat4 => ({
  color: s.color,
  name: String(s.name ?? '').slice(0, 40),
  kind: s.kind === 'host' || s.kind === 'guest' || s.kind === 'ai' ? s.kind : 'open',
  rematch: s.rematch === true,
});
function isState4(s: unknown): s is State4 {
  if (!isRec(s)) return false;
  const perPlayer = (x: unknown) => isRec(x) && ORDER.every((c) => c in x);
  return (
    Array.isArray(s.board) &&
    s.board.length === 196 &&
    s.board.every((p) => p === null || (isRec(p) && isP4(p.color) && typeof p.kind === 'string' && p.kind.length === 1 && 'KQRBNP'.includes(p.kind))) &&
    isP4(s.turn) &&
    perPlayer(s.alive) &&
    perPlayer(s.captured) &&
    ORDER.every((c) => Array.isArray((s.captured as Record<string, unknown>)[c])) &&
    Array.isArray(s.log) &&
    Array.isArray(s.events) &&
    Array.isArray(s.out) &&
    (s.result === null || isRec(s.result))
  );
}
export { isP4 };

/** Shared engine for every session that holds the real game (local and online host). */
abstract class Authority4 extends GameStore<State4, Snap4> {
  protected alive = true;
  protected game: State4 | null = null;

  protected seatOf(c: P4) {
    return this.snap.seats.find((s) => s.color === c)!;
  }

  protected commit(next: State4) {
    this.game = next;
    this.publish();
    this.maybeThink();
  }

  protected publish() {
    this.set({ state: this.game });
  }

  protected async maybeThink() {
    const g = this.game;
    if (!g || g.result || this.seatOf(g.turn).kind !== 'ai') {
      if (this.snap.thinking) this.set({ thinking: false });
      return;
    }
    this.set({ thinking: true });
    const [m] = await Promise.all([think4(g, this.snap.level), new Promise((r) => setTimeout(r, 420))]);
    if (!this.alive || this.game !== g) return;
    const next = m ? tryMove4(g, g.turn, m.from, m.to) : resign4(g, g.turn);
    this.commit(next ?? resign4(g, g.turn));
  }

  leave() {
    this.alive = false;
  }
}

/* ------------------------------------------------------------------ */
/* Same screen, or you (Red) against three computers                   */
/* ------------------------------------------------------------------ */

export class LocalSession4 extends Authority4 implements Session4 {
  constructor(level: Level | null) {
    const seats: Seat4[] = ORDER.map((color, i) => ({
      color,
      name: level ? (i === 0 ? 'You' : COMPUTER) : `Player ${i + 1}`,
      kind: level && i > 0 ? 'ai' : 'host',
    }));
    super({
      kind: level ? 'ai' : 'local',
      me: level ? 'r' : null,
      phase: 'game',
      state: null,
      seats,
      thinking: false,
      level: level ?? 'medium',
      code: null,
      role: null,
      connected: true,
      notice: null,
    });
    this.commit(createGame4());
  }

  move(from: number, to: number) {
    const g = this.game!;
    if (this.seatOf(g.turn).kind === 'ai') return;
    const next = tryMove4(g, g.turn, from, to);
    if (next) this.commit(next);
  }

  resign() {
    const g = this.game!;
    const who = this.snap.me ?? g.turn;
    this.commit(resign4(g, who));
  }
}

/* ------------------------------------------------------------------ */
/* Online host — Red. Empty seats are filled by computers at start.    */
/* ------------------------------------------------------------------ */

export class HostSession4 extends Authority4 implements Session4 {
  /** Passes call set-up messages between the players. */
  private hub = new VoiceHub((to, v) => {
    if (to === 'r') return this.voice.receive(v);
    const { peerId } = this.seatOf(to);
    if (peerId) this.room.send(peerId, { t: 'voice4', v } satisfies HostMsg);
  });
  readonly voice: GroupCall = new GroupCall('r', (v) => this.hub.receive('r', v, this.players()), roomVoice(this.snap.code!));
  readonly chat = new RoomChat((text) => this.relayChat('r', text));
  private chatLimits = new Map<string, () => boolean>();

  constructor(private room: HostRoom, myName: string, level: Level) {
    super({
      kind: 'online',
      me: 'r',
      phase: 'lobby',
      state: null,
      seats: ORDER.map((color, i) => ({
        color,
        name: i === 0 ? myName : 'Open seat',
        kind: i === 0 ? 'host' : 'open',
      })),
      thinking: false,
      level,
      code: room.code,
      role: 'host',
      connected: true,
      notice: null,
    });

    room.onJoin = (id) => {
      const seat = this.snap.seats.find((s) => s.kind === 'open');
      if (!seat || this.snap.phase === 'game') {
        room.send(id, { t: 'full' } satisfies HostMsg);
        setTimeout(() => room.kick(id), 300);
        return;
      }
      room.send(id, { t: 'welcome', mode: '4p', seat: seat.color } satisfies HostMsg);
      this.setSeat(seat.color, { kind: 'guest', peerId: id, name: 'Joining…' });
    };
    room.onLeave = (id) => {
      const seat = this.snap.seats.find((s) => s.peerId === id);
      if (!seat) return;
      this.chatLimits.delete(id);
      if (this.snap.phase === 'lobby') this.setSeat(seat.color, { kind: 'open', peerId: undefined, name: 'Open seat' });
      else {
        // A player dropped mid-game: a computer takes over their pieces.
        this.setSeat(seat.color, { kind: 'ai', peerId: undefined, rematch: false, name: `${seat.name} (computer)` });
        this.set({ notice: `${seat.name} left — a computer took over.` });
        this.maybeThink();
      }
      this.hub.remove(seat.color, this.players());
      // Only computers left: no reason to keep the microphone open.
      if (this.players().length < 2) this.voice.leave();
    };
    room.onMessage = (id, raw) => this.onGuest(id, raw as GuestMsg);
  }

  setLevel(level: Level) {
    this.set({ level });
  }

  private setSeat(c: P4, patch: Partial<Seat4>) {
    this.set({ seats: this.snap.seats.map((s) => (s.color === c ? { ...s, ...patch } : s)) });
    this.room.broadcast({ t: 'seats', seats: this.snap.seats } satisfies HostMsg);
  }

  /** Seats with a person in them. */
  private players(): P4[] {
    return this.snap.seats.filter((s) => s.kind === 'host' || s.kind === 'guest').map((s) => s.color);
  }

  private relayChat(from: P4, text: string) {
    for (const s of this.snap.seats) {
      if (s.peerId && s.color !== from) this.room.send(s.peerId, { t: 'chat4', from, text } satisfies HostMsg);
    }
  }

  private onGuest(id: string, m: GuestMsg) {
    const seat = this.snap.seats.find((s) => s.peerId === id);
    if (!seat || typeof m !== 'object' || m === null) return;
    if (m.t === 'hello') {
      this.setSeat(seat.color, { name: String(m.name || 'Friend').slice(0, 20) });
      this.hub.greet(seat.color);
    } else if (m.t === 'voice4') this.hub.receive(seat.color, m.v, this.players());
    else if (m.t === 'chat4') {
      const text = cleanChat(m.text);
      let may = this.chatLimits.get(id);
      if (!may) this.chatLimits.set(id, (may = limiter(10, 5000)));
      if (!text || !may()) return;
      this.relayChat(seat.color, text);
      this.chat.receive(text, { color: seat.color, name: seat.name });
    }
    else if (m.t === 'move4' && this.game) {
      const next = tryMove4(this.game, seat.color, m.from, m.to);
      if (next) this.commit(next);
    } else if (m.t === 'resign4' && this.game) this.commit(resign4(this.game, seat.color));
    else if (m.t === 'rematch' && this.game?.result) this.setSeat(seat.color, { rematch: true });
  }

  protected publish() {
    super.publish();
    if (this.game) this.room.broadcast({ t: 'state4', state: this.game, seats: this.snap.seats } satisfies HostMsg);
  }

  start() {
    const seats = this.snap.seats.map((s): Seat4 => ({
      ...s,
      rematch: false,
      ...(s.kind === 'open' ? { kind: 'ai', name: COMPUTER } : {}),
    }));
    this.set({ seats, phase: 'game', notice: null });
    this.commit(createGame4());
    if (this.players().length > 1) void this.voice.start();
  }

  requestRematch() {
    if (this.game?.result) this.start();
  }

  move(from: number, to: number) {
    if (!this.game) return;
    const next = tryMove4(this.game, 'r', from, to);
    if (next) this.commit(next);
  }

  resign() {
    if (this.game) this.commit(resign4(this.game, 'r'));
  }

  leave() {
    super.leave();
    this.voice.leave();
    this.voice.close();
    this.room.close();
  }
}

/* ------------------------------------------------------------------ */
/* Online guest                                                        */
/* ------------------------------------------------------------------ */

export class GuestSession4 extends GameStore<State4, Snap4> implements Session4 {
  readonly voice: GroupCall = new GroupCall(
    this.snap.me!,
    (v) => this.room.send({ t: 'voice4', v } satisfies GuestMsg),
    roomVoice(this.snap.code!),
  );
  readonly chat = new RoomChat((text) => this.room.send({ t: 'chat4', text } satisfies GuestMsg));

  constructor(private room: GuestRoom, seat: P4, code: string) {
    super({
      kind: 'online',
      me: seat,
      phase: 'lobby',
      state: null,
      seats: [],
      thinking: false,
      level: 'medium',
      code,
      role: 'guest',
      connected: true,
      notice: null,
    });
    room.onMessage = (raw) => {
      const m = raw as HostMsg;
      if (typeof m !== 'object' || m === null) return;
      if (m.t === 'seats' && isSeats(m.seats)) this.set({ seats: m.seats.map(cleanSeat) });
      if (m.t === 'state4' && isSeats(m.seats) && isState4(m.state)) {
        this.set({ state: m.state, seats: m.seats.map(cleanSeat), phase: 'game' });
        void this.voice.start();
      }
      if (m.t === 'voice4') this.voice.receive(m.v);
      if (m.t === 'chat4' && isP4(m.from)) {
        this.chat.receive(m.text, { color: m.from, name: this.snap.seats.find((s) => s.color === m.from)?.name ?? NAMES[m.from] });
      }
    };
    room.onClose = () => {
      this.voice.close();
      this.set({ connected: false });
    };
  }

  move(from: number, to: number) {
    this.room.send({ t: 'move4', from, to } satisfies GuestMsg);
  }

  resign() {
    this.room.send({ t: 'resign4' } satisfies GuestMsg);
  }

  requestRematch() {
    if (this.snap.state?.result) this.room.send({ t: 'rematch' } satisfies GuestMsg);
  }

  leave() {
    this.voice.leave();
    this.voice.close();
    this.room.close();
  }
}
