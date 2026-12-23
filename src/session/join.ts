import type { HostMsg } from '../net/protocol';
import { GuestRoom, normalizeCode } from '../net/room';
import { GuestSession2 } from './session2';
import { GuestSession4 } from './session4';

export type Joined = { mode: '2p'; session: GuestSession2 } | { mode: '4p'; session: GuestSession4 };

/** Connect to a room by code and wait for the host to say which game it is. */
export async function joinByCode(rawCode: string, name: string): Promise<Joined> {
  const code = normalizeCode(rawCode);
  const room = await GuestRoom.join(code);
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
      if (m.t === 'full') {
        clearTimeout(timer);
        room.close();
        reject(new Error('That room is already full or the game has started.'));
      } else if (m.t === 'welcome') {
        clearTimeout(timer);
        const joined: Joined =
          m.mode === '2p'
            ? { mode: '2p', session: new GuestSession2(room, m.settings, m.hostName, code) }
            : { mode: '4p', session: new GuestSession4(room, m.seat, code) };
        room.send({ t: 'hello', name });
        resolve(joined);
      }
    };
  });
}
