import { dealSettings } from '../engine/engine';
import type { Settings } from '../engine/types';
import { Lobby, matchKey } from '../net/match';
import { relaySupported } from '../net/relay';
import { HostRoom, MATCH_CODE_LENGTH } from '../net/room';
import { joinByCode } from './join';
import { HostSession2, type Session2 } from './session2';

export type MatchStatus = 'seeking' | 'connecting' | 'offline';

/** How long the opponent may take to enter the room we opened. */
const ENTER_MS = 40000;
/** Report trouble if no lobby server is reachable by then. */
const OFFLINE_MS = 10000;

/**
 * Look for a stranger who wants the same rules. Keeps looking until a game is
 * ready or the returned function is called.
 */
export function findOpponent(
  settings: Settings,
  name: string,
  onStatus: (s: MatchStatus) => void,
  onFound: (s: Session2) => void,
): () => void {
  let done = false;
  let lobby: Lobby | null = null;
  /** Bumped whenever a pairing ends, so late results of an old one are dropped. */
  let attempt = 0;
  let abort = () => {};
  const started = Date.now();
  let connecting = false;
  let last: MatchStatus = 'seeking';

  const report = () => {
    const next = connecting ? 'connecting' : lobby?.ready || Date.now() - started < OFFLINE_MS ? 'seeking' : 'offline';
    if (next !== last && !done) onStatus((last = next));
  };
  const timer = setInterval(report, 500);

  const stop = () => {
    done = true;
    attempt++;
    clearInterval(timer);
    abort();
    abort = () => {};
  };
  const found = (session: Session2) => {
    abort = () => {};
    stop();
    // Everything from here on happens in the room.
    lobby?.finish();
    onFound(session);
  };
  const begin = () => {
    connecting = true;
    report();
    return ++attempt;
  };
  const reset = () => {
    attempt++;
    connecting = false;
    abort();
    abort = () => {};
    report();
  };
  const failed = () => {
    lobby?.pairing.abandon();
    lobby?.pairing.resume();
    reset();
  };

  const host = async () => {
    const mine = begin();
    try {
      const room = await HostRoom.open(MATCH_CODE_LENGTH);
      if (mine !== attempt) return room.close();
      const session = new HostSession2(room, dealSettings(settings), name, true);
      const late = setTimeout(failed, ENTER_MS);
      const unsubscribe = session.subscribe(() => {
        if (!session.getSnap().oppConnected) return;
        clearTimeout(late);
        unsubscribe();
        found(session);
      });
      abort = () => {
        clearTimeout(late);
        unsubscribe();
        session.leave();
      };
      lobby?.pairing.sendRoom(room.code);
    } catch {
      if (mine === attempt) failed();
    }
  };

  const join = async (code: string) => {
    const mine = begin();
    try {
      const { session } = await joinByCode(code, name, settings);
      if (mine !== attempt) return session.leave();
      found(session as Session2);
    } catch {
      if (mine === attempt) failed();
    }
  };

  if (!relaySupported()) {
    clearInterval(timer);
    onStatus('offline');
    return () => {};
  }
  void Lobby.open(matchKey(settings), { onHost: host, onJoin: join, onCancel: reset }).then((l) => {
    if (done) l.close();
    else lobby = l;
  });

  return () => {
    if (done) return;
    stop();
    lobby?.close();
  };
}
