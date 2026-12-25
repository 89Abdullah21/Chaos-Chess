import type { Settings } from '../engine/types';
import { matchKey } from '../net/match';
import type { HostMsg } from '../net/protocol';
import { CODE_LENGTH, GuestRoom, MATCH_CODE_LENGTH, normalizeCode } from '../net/room';
import { GuestSession2 } from './session2';
import { GuestSession4, isP4 } from './session4';
import { cleanSettings } from '../engine/validate';

export type Joined = { mode: '2p'; session: GuestSession2 } | { mode: '4p'; session: GuestSession4 };

/**
 * Connect to a room by code and wait for the host to say which game it is.
 * With `matched`, the room was arranged by matchmaking and must use those rules.
 */
export async function joinByCode(rawCode: string, name: string, matched?: Settings): Promise<Joined> {
  const length = matched ? MATCH_CODE_LENGTH : CODE_LENGTH;
  const code = normalizeCode(rawCode, length);
  // A matched room always has a long code: a short one did not come from this game.
  if (matched && code.length !== length) throw new Error('That room could not be found.');
  const room = await GuestRoom.join(code, length);
  return new Promise<Joined>((resolve, reject) => {
    const timer = setTimeout(() => {
      room.close();
      reject(new Error('The host did not answer. Please try again.'));
    }, 10000);
    room.onClose = () => {
      clearTimeout(timer);
      reject(new Error('The room closed.'));
    };
    room.onMessage = (raw) => {
      const m = raw as HostMsg;
      if (typeof m !== 'object' || m === null) return;
      if (m.t === 'full') {
        clearTimeout(timer);
        room.close();
        reject(new Error('That room is already full or the game has started.'));
      } else if (m.t === 'welcome') {
        clearTimeout(timer);
        const settings = m.mode === '2p' ? cleanSettings(m.settings) : null;
        if ((m.mode !== '2p' && (m.mode !== '4p' || !isP4(m.seat))) || (matched && (!settings || matchKey(settings) !== matchKey(matched)))) {
          room.close();
          reject(new Error(matched ? 'That game uses different rules.' : 'The host sent something unexpected. Please try again.'));
          return;
        }
        const joined: Joined =
          m.mode === '2p'
            ? { mode: '2p', session: new GuestSession2(room, settings!, String(m.hostName ?? 'Host').slice(0, 20), code, !!matched) }
            : { mode: '4p', session: new GuestSession4(room, m.seat, code) };
        room.send({ t: 'hello', name });
        resolve(joined);
      }
    };
  });
}
