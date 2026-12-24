import type { Action, PrivateMessage } from '../engine/actions';
import type { GameState, Settings, SetupChoice } from '../engine/types';
import type { P4, State4 } from '../engine4/engine4';
import type { FromHub, ToHub } from '../session/groupCall';
import type { VoiceMsg } from '../session/voice';

export type GameMode = '2p' | '4p';

export interface Seat4 {
  color: P4;
  name: string;
  kind: 'host' | 'guest' | 'ai' | 'open';
  peerId?: string;
  /** This guest has asked for another game. */
  rematch?: boolean;
}

/** Host → guest */
export type HostMsg =
  | { t: 'welcome'; mode: '2p'; settings: Settings; hostName: string }
  | { t: 'welcome'; mode: '4p'; seat: P4 }
  | { t: 'full' }
  | { t: 'opp-ready' }
  | { t: 'state2'; state: GameState }
  | { t: 'private'; msg: PrivateMessage }
  | { t: 'notice'; text: string }
  | { t: 'draw-offer' }
  | { t: 'draw-declined' }
  | { t: 'rematch' }
  | { t: 'chat'; text: string }
  | { t: 'voice'; v: VoiceMsg }
  | { t: 'rematch-start'; settings: Settings }
  | { t: 'seats'; seats: Seat4[] }
  | { t: 'state4'; state: State4; seats: Seat4[] }
  | { t: 'chat4'; from: P4; text: string }
  | { t: 'voice4'; v: FromHub };

/** Guest → host */
export type GuestMsg =
  | { t: 'hello'; name: string }
  | { t: 'setup'; choice: SetupChoice }
  | { t: 'action'; action: Action }
  | { t: 'draw-offer' }
  | { t: 'draw-answer'; accept: boolean }
  | { t: 'rematch' }
  | { t: 'chat'; text: string }
  | { t: 'voice'; v: VoiceMsg }
  | { t: 'move4'; from: number; to: number }
  | { t: 'resign4' }
  | { t: 'chat4'; text: string }
  | { t: 'voice4'; v: ToHub };
