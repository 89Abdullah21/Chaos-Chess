import { think2, type Level } from '../ai/client';
import { reduce, type Action, type PrivateMessage } from '../engine/actions';
import { createGame, dealSettings } from '../engine/engine';
import { viewFor } from '../engine/view';
import { cleanSettings, isGameState } from '../engine/validate';
import type { Color, GameState, Settings, SetupChoice } from '../engine/types';
import type { GuestMsg, HostMsg } from '../net/protocol';
import type { GuestRoom, HostRoom } from '../net/room';
import { addChat, cleanChat, limiter, type ChatMsg } from './chat';
import { GameStore } from './timeline';
import { VoiceCall, type VoiceMsg } from './voice';
import { roomVoice } from './voiceLink';

export interface Snap2 {
  kind: 'local' | 'ai' | 'online';
  /** The player using this screen; null in same-screen games (whoever's turn it is). */
  me: Color | null;
  phase: 'waiting' | 'setup' | 'ready' | 'game';
  settings: Settings;
  state: GameState | null;
  privateMsg: PrivateMessage | null;
  notice: string | null;
  drawOffer: 'none' | 'sent' | 'received';
  /** Online only: who has asked for another game. It starts once both have. */
  rematch: 'none' | 'sent' | 'received';
  thinking: boolean;
  level: Level | null;
  /** Online only. */
  code: string | null;
  role: 'host' | 'guest' | null;
  oppName: string | null;
  oppConnected: boolean;
  /** Paired with a stranger by matchmaking, rather than sharing a code with a friend. */
  matched: boolean;
  oppReady: boolean;
  /** Online only. Kept through rematches. */
  chat: ChatMsg[];
  unread: number;
  chatMuted: boolean;
}

export interface Session2 extends GameStore<GameState, Snap2> {
  dispatch(a: Action): void;
  submitSetup(choice: SetupChoice): void;
  offerDraw(): void;
  answerDraw(accept: boolean): void;
  /** Online only: ask for (or agree to) another game in the same room. */
  requestRematch?(): void;
  /** Online only. False when nothing was sent: empty, or too many in a row. */
  sendChat?(text: string): boolean;
  readChat?(): void;
  muteChat?(muted: boolean): void;
  /** Online only. Starts with the game and lasts through rematches. */
  voice?: VoiceCall;
  clearPrivate(): void;
  leave(): void;
}

const NO_CHAT = { chat: [], unread: 0, chatMuted: false } satisfies Partial<Snap2>;

const base = (settings: Settings): Snap2 => ({
  kind: 'local',
  me: null,
  phase: 'game',
  settings,
  state: null,
  privateMsg: null,
  notice: null,
  drawOffer: 'none',
  rematch: 'none',
  thinking: false,
  level: null,
  code: null,
  role: null,
  oppName: null,
  oppConnected: true,
  matched: false,
  oppReady: false,
  ...NO_CHAT,
});

/** In a matched game, whoever walks out loses. */
export const OPPONENT_LEFT = 'Your opponent left the game';

/** Strangers' messages can hold anything. */
const cleanChoice = (c: Partial<SetupChoice> | null | undefined): SetupChoice => ({
  secretQueenId: typeof c?.secretQueenId === 'string' ? c.secretQueenId : null,
  agentTargetId: typeof c?.agentTargetId === 'string' ? c.agentTargetId : null,
  mines: Array.isArray(c?.mines) ? c.mines.filter((x) => Number.isInteger(x)) : [],
});

/** Back to choosing secrets, with nothing left over from the last game. */
const FRESH = {
  phase: 'setup',
  state: null,
  privateMsg: null,
  notice: null,
  drawOffer: 'none',
  rematch: 'none',
  oppReady: false,
} satisfies Partial<Snap2>;

/* ------------------------------------------------------------------ */
/* Same screen, or against the computer                                */
/* ------------------------------------------------------------------ */

export class LocalSession2 extends GameStore<GameState, Snap2> implements Session2 {
  private full: GameState;
  private alive = true;

  constructor(settings: Settings, setup: Record<Color, SetupChoice>, private aiLevel: Level | null) {
    super({ ...base(settings), kind: aiLevel ? 'ai' : 'local', me: aiLevel ? 'w' : null, level: aiLevel });
    this.full = createGame(settings, setup);
    this.publish();
  }

  private publish() {
    this.set({ state: this.aiLevel ? viewFor(this.full, 'w') : this.full });
    this.maybeThink();
  }

  private async maybeThink() {
    if (!this.aiLevel || this.full.result || this.full.turn !== 'b') {
      if (this.snap.thinking) this.set({ thinking: false });
      return;
    }
    this.set({ thinking: true });
    const snapshot = this.full;
    const [action] = await Promise.all([think2(snapshot, this.aiLevel), new Promise((r) => setTimeout(r, 450))]);
    if (!this.alive || this.full !== snapshot) return;
    this.full = reduce(this.full, 'b', action).state;
    this.set({ thinking: false });
    this.publish();
  }

  dispatch(a: Action) {
    const by = this.aiLevel ? 'w' : this.full.turn;
    const out = reduce(this.full, by, a);
    if (out.state !== this.full) {
      this.full = out.state;
      this.set({ privateMsg: out.private ?? null, notice: out.notice ?? null });
      this.publish();
    } else this.set({ notice: out.notice ?? null });
  }

  submitSetup() {}
  offerDraw() {
    // Same screen: both players are here, so an offer is an agreement.
    this.dispatch({ t: 'draw' });
  }
  answerDraw() {}
  clearPrivate() {
    this.set({ privateMsg: null });
  }
  leave() {
    this.alive = false;
  }
}

/** Chat and voice work the same way for both ends of an online game. */
abstract class OnlineSession2 extends GameStore<GameState, Snap2> {
  private maySend = limiter(6, 5000);
  // A little looser, as messages can bunch up on the way.
  private mayReceive = limiter(10, 5000);

  readonly voice = new VoiceCall(
    this.snap.role === 'host',
    (v) => this.transmit({ t: 'voice', v }),
    roomVoice(this.snap.code!),
  );

  protected abstract transmit(m: { t: 'chat'; text: string } | { t: 'voice'; v: VoiceMsg }): void;

  protected receiveChat(raw: unknown) {
    const text = cleanChat(raw);
    if (!text || this.snap.chatMuted || !this.mayReceive()) return;
    this.set({ chat: addChat(this.snap.chat, false, text), unread: this.snap.unread + 1 });
  }

  sendChat(raw: string) {
    const text = cleanChat(raw);
    if (!text || !this.snap.oppConnected || !this.maySend()) return false;
    this.transmit({ t: 'chat', text });
    this.set({ chat: addChat(this.snap.chat, true, text) });
    return true;
  }

  readChat() {
    if (this.snap.unread) this.set({ unread: 0 });
  }

  muteChat(chatMuted: boolean) {
    this.set({ chatMuted });
  }
}

/* ------------------------------------------------------------------ */
/* Online — host (plays White, runs the rules)                         */
/* ------------------------------------------------------------------ */

export class HostSession2 extends OnlineSession2 implements Session2 {
  private full: GameState | null = null;
  private guest: string | null = null;
  private mine: SetupChoice | null = null;
  private theirs: SetupChoice | null = null;

  constructor(private room: HostRoom, settings: Settings, private myName: string, matched = false) {
    super({ ...base(settings), kind: 'online', me: 'w', phase: 'waiting', code: room.code, role: 'host', oppConnected: false, matched });
    room.onJoin = (id) => {
      if (this.guest || this.full) {
        room.send(id, { t: 'full' } satisfies HostMsg);
        setTimeout(() => room.kick(id), 300);
        return;
      }
      this.guest = id;
      room.send(id, { t: 'welcome', mode: '2p', settings: this.snap.settings, hostName: this.myName } satisfies HostMsg);
      this.set({ oppConnected: true, phase: this.mine ? 'ready' : 'setup' });
    };
    room.onLeave = (id) => {
      if (id !== this.guest) return;
      this.voice.drop();
      if (this.full) {
        this.set({ oppConnected: false });
        if (matched && !this.full.result) {
          this.full = { ...this.full, result: { winner: 'w', reason: OPPONENT_LEFT } };
          this.publish();
        }
        return;
      }
      this.guest = null;
      this.theirs = null;
      this.set({ oppConnected: false, oppReady: false, oppName: null, phase: 'waiting', ...NO_CHAT });
    };
    room.onMessage = (id, raw) => this.onGuest(id, raw as GuestMsg);
  }

  private send(msg: HostMsg) {
    if (this.guest) this.room.send(this.guest, msg);
  }

  protected transmit(m: HostMsg) {
    this.send(m);
  }

  private onGuest(id: string, m: GuestMsg) {
    if (id !== this.guest || typeof m !== 'object' || m === null) return;
    switch (m.t) {
      case 'hello':
        this.set({ oppName: String(m.name || 'Friend').slice(0, 20) });
        break;
      case 'setup':
        if (this.full) return;
        this.theirs = cleanChoice(m.choice);
        this.set({ oppReady: true });
        this.maybeStart();
        break;
      case 'action': {
        // A draw needs both players, so it is never a guest's own action.
        if (!this.full || m.action?.t === 'draw') return;
        const out = reduce(this.full, 'b', m.action);
        if (out.private) this.send({ t: 'private', msg: out.private });
        if (out.notice) this.send({ t: 'notice', text: out.notice });
        if (out.state !== this.full) {
          this.full = out.state;
          this.publish();
        }
        break;
      }
      case 'chat':
        this.receiveChat(m.text);
        break;
      case 'voice':
        this.voice.receive(m.v);
        break;
      case 'draw-offer':
        if (this.full && !this.full.result) this.set({ drawOffer: 'received' });
        break;
      case 'draw-answer':
        if (this.snap.drawOffer !== 'sent' || !this.full) return;
        if (m.accept) {
          this.full = reduce(this.full, 'w', { t: 'draw' }).state;
          this.publish();
        } else this.set({ drawOffer: 'none', notice: 'Your draw offer was declined.' });
        break;
      case 'rematch':
        if (!this.full?.result) return;
        if (this.snap.rematch === 'sent') this.restart();
        else this.set({ rematch: 'received' });
        break;
    }
  }

  requestRematch() {
    if (!this.full?.result || !this.snap.oppConnected) return;
    if (this.snap.rematch === 'received') this.restart();
    else {
      this.set({ rematch: 'sent' });
      this.send({ t: 'rematch' });
    }
  }

  private restart() {
    this.full = null;
    this.mine = null;
    this.theirs = null;
    const settings = dealSettings(this.snap.settings);
    this.send({ t: 'rematch-start', settings });
    this.set({ ...FRESH, settings });
  }

  private maybeStart() {
    if (!this.mine || !this.theirs || this.full) return;
    this.full = createGame(this.snap.settings, { w: this.mine, b: this.theirs });
    this.set({ phase: 'game' });
    this.publish();
    void this.voice.start();
  }

  private publish() {
    if (!this.full) return;
    this.set({ state: viewFor(this.full, 'w'), drawOffer: this.full.result ? 'none' : this.snap.drawOffer });
    this.send({ t: 'state2', state: viewFor(this.full, 'b') });
  }

  submitSetup(choice: SetupChoice) {
    this.mine = choice;
    this.set({ phase: 'ready' });
    this.send({ t: 'opp-ready' });
    this.maybeStart();
  }

  dispatch(a: Action) {
    if (!this.full) return;
    const out = reduce(this.full, 'w', a);
    this.set({ privateMsg: out.private ?? null, notice: out.notice ?? null });
    if (out.state !== this.full) {
      this.full = out.state;
      this.publish();
    }
  }

  offerDraw() {
    if (!this.full || this.full.result) return;
    this.send({ t: 'draw-offer' });
    this.set({ drawOffer: 'sent' });
  }

  answerDraw(accept: boolean) {
    if (!this.full || this.snap.drawOffer !== 'received') return;
    if (accept) {
      this.full = reduce(this.full, 'w', { t: 'draw' }).state;
      this.publish();
    } else {
      this.send({ t: 'draw-declined' });
      this.set({ drawOffer: 'none' });
    }
  }

  clearPrivate() {
    this.set({ privateMsg: null });
  }

  leave() {
    this.voice.leave();
    this.voice.close();
    this.room.close();
  }
}

/* ------------------------------------------------------------------ */
/* Online — guest (plays Black)                                        */
/* ------------------------------------------------------------------ */

export class GuestSession2 extends OnlineSession2 implements Session2 {
  constructor(private room: GuestRoom, settings: Settings, hostName: string, code: string, matched = false) {
    super({ ...base(settings), kind: 'online', me: 'b', phase: 'setup', code, role: 'guest', oppName: hostName, matched });
    room.onMessage = (raw) => this.onHost(raw as HostMsg);
    room.onClose = () => {
      this.voice.close();
      const { state } = this.snap;
      const won = matched && state && !state.result;
      this.set({
        oppConnected: false,
        ...(won ? { state: { ...state, result: { winner: 'b', reason: OPPONENT_LEFT } }, drawOffer: 'none' } : {}),
      });
    };
  }

  protected transmit(m: GuestMsg) {
    this.room.send(m);
  }

  private onHost(m: HostMsg) {
    if (typeof m !== 'object' || m === null) return;
    switch (m.t) {
      case 'opp-ready':
        this.set({ oppReady: true });
        break;
      case 'state2':
        if (!isGameState(m.state)) return;
        this.set({
          state: { ...m.state, settings: cleanSettings(m.state.settings) },
          phase: 'game',
          drawOffer: m.state.result ? 'none' : this.snap.drawOffer,
        });
        void this.voice.start();
        break;
      case 'private': {
        const tone = m.msg?.tone;
        this.set({
          privateMsg: {
            title: String(m.msg?.title ?? '').slice(0, 80),
            body: String(m.msg?.body ?? '').slice(0, 400),
            tone: tone === 'danger' || tone === 'success' ? tone : 'secret',
          },
        });
        break;
      }
      case 'notice':
        this.set({ notice: String(m.text ?? '').slice(0, 200) });
        break;
      case 'chat':
        this.receiveChat(m.text);
        break;
      case 'voice':
        this.voice.receive(m.v);
        break;
      case 'draw-offer':
        this.set({ drawOffer: 'received' });
        break;
      case 'draw-declined':
        this.set({ drawOffer: 'none', notice: 'Your draw offer was declined.' });
        break;
      case 'rematch':
        // If we asked at the same moment, the host starts the game on receiving ours.
        if (this.snap.rematch === 'none') this.set({ rematch: 'received' });
        break;
      case 'rematch-start':
        this.set({ ...FRESH, settings: cleanSettings(m.settings) });
        break;
    }
  }

  requestRematch() {
    if (!this.snap.state?.result || !this.snap.oppConnected) return;
    this.set({ rematch: 'sent' });
    this.room.send({ t: 'rematch' } satisfies GuestMsg);
  }

  submitSetup(choice: SetupChoice) {
    this.room.send({ t: 'setup', choice } satisfies GuestMsg);
    this.set({ phase: 'ready' });
  }

  dispatch(a: Action) {
    this.set({ notice: null });
    this.room.send({ t: 'action', action: a } satisfies GuestMsg);
  }

  offerDraw() {
    this.room.send({ t: 'draw-offer' } satisfies GuestMsg);
    this.set({ drawOffer: 'sent' });
  }

  answerDraw(accept: boolean) {
    this.room.send({ t: 'draw-answer', accept } satisfies GuestMsg);
    this.set({ drawOffer: 'none' });
  }

  clearPrivate() {
    this.set({ privateMsg: null });
  }

  leave() {
    this.voice.leave();
    this.voice.close();
    this.room.close();
  }
}
