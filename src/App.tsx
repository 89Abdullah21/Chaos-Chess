import { useEffect, useRef, useState } from 'react';
import { aiSetup } from './ai/ai2';
import type { Level } from './ai/client';
import { dealSettings } from './engine/engine';
import { cleanSettings } from './engine/validate';
import type { Color, Settings, SetupChoice } from './engine/types';
import type { GameMode } from './net/protocol';
import { HostRoom, normalizeCode } from './net/room';
import { joinByCode } from './session/join';
import { findOpponent, type MatchStatus } from './session/match';
import { HostSession2, LocalSession2, type Session2 } from './session/session2';
import { HostSession4, LocalSession4, type Session4 } from './session/session4';
import { Home, ModeScreen, type OpponentPick, type StartChoice } from './ui/Menu';
import { Matching, Play2, Play4 } from './ui/Rooms';
import { Setup } from './ui/Setup';

type Screen =
  | { s: 'home' }
  | { s: 'mode'; mode: GameMode }
  | { s: 'setup2'; level: Level | null; settings: Settings }
  | { s: 'matching'; status: MatchStatus; settings: Settings }
  | { s: 'play2'; session: Session2; again?: () => void }
  | { s: 'play4'; session: Session4; again?: () => void };

const SETTINGS_KEY = 'chaos-chess:settings';
const NAME_KEY = 'chaos-chess:name';

/** Saved values may be missing, damaged or edited by hand, so callers clean what they get. */
function load(key: string): unknown {
  try {
    const raw = localStorage.getItem(key);
    if (raw) return JSON.parse(raw);
  } catch {
    /* storage unavailable or damaged */
  }
  return undefined;
}
function save(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage unavailable */
  }
}

/** A ?join=CODE invite link pre-fills the join box. */
function inviteCode(): string {
  const code = normalizeCode(new URLSearchParams(location.search).get('join') ?? '');
  if (code) history.replaceState(null, '', location.pathname);
  return code;
}

const needsSetup = (s: Settings) => s.secretQueen || s.sleeperAgent || s.mines;

export default function App() {
  const [screen, setScreen] = useState<Screen>({ s: 'home' });
  const [settings, setSettings] = useState<Settings>(() => cleanSettings(load(SETTINGS_KEY)));
  const [name, setName] = useState<string>(() => {
    const saved = load(NAME_KEY);
    return typeof saved === 'string' ? saved.slice(0, 20) : '';
  });
  const [pick, setPick] = useState<OpponentPick>({ kind: 'ai', level: 'medium' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [initialCode] = useState(inviteCode);
  const sessionRef = useRef<{ leave(): void } | null>(null);

  const stopSearch = useRef<() => void>(() => {});
  useEffect(() => () => stopSearch.current(), []);

  const updateSettings = (s: Settings) => {
    setSettings(s);
    save(SETTINGS_KEY, s);
  };
  const updateName = (n: string) => {
    setName(n);
    save(NAME_KEY, n);
  };
  const displayName = name.trim() || 'Player';

  // Every screen opens at the top, however far the last one was scrolled.
  useEffect(() => void window.scrollTo(0, 0), [screen.s]);

  const show = (next: Screen) => {
    if ('session' in next) sessionRef.current = next.session;
    setScreen(next);
  };

  const goHome = () => {
    stopSearch.current();
    sessionRef.current?.leave();
    sessionRef.current = null;
    setError(null);
    setScreen({ s: 'home' });
  };

  /* ---------------- 2 players ---------------- */

  /** Deal a new game, then let the players choose their secrets if the rules need any. */
  const newLocal2 = (level: Level | null) => {
    const dealt = dealSettings(settings);
    if (needsSetup(dealt)) show({ s: 'setup2', level, settings: dealt });
    else startLocal2(level, dealt, empty2());
  };

  const startLocal2 = (level: Level | null, dealt: Settings, choices: Record<Color, SetupChoice>) => {
    sessionRef.current?.leave();
    const setup = level ? { w: choices.w, b: aiSetup(dealt, 'b') } : choices;
    const session = new LocalSession2(dealt, setup, level);
    show({ s: 'play2', session, again: () => newLocal2(level) });
  };

  /* ---------------- 4 players ---------------- */

  const startLocal4 = (level: Level | null) => {
    sessionRef.current?.leave();
    const session = new LocalSession4(level);
    show({ s: 'play4', session, again: () => startLocal4(level) });
  };

  /* ---------------- matchmaking ---------------- */

  const findMatch = () => {
    stopSearch.current();
    sessionRef.current?.leave();
    sessionRef.current = null;
    show({ s: 'matching', status: 'seeking', settings });
    stopSearch.current = findOpponent(
      settings,
      displayName,
      (status) => setScreen((cur) => (cur.s === 'matching' ? { ...cur, status } : cur)),
      (session) => show({ s: 'play2', session }),
    );
  };

  /* ---------------- start / join ---------------- */

  const start = async (mode: GameMode, c: StartChoice) => {
    setError(null);
    if (c.kind === 'match') return findMatch();
    if (c.kind === 'online') {
      setBusy(true);
      try {
        const room = await HostRoom.open();
        if (mode === '2p') show({ s: 'play2', session: new HostSession2(room, dealSettings(settings), displayName) });
        else show({ s: 'play4', session: new HostSession4(room, displayName, 'medium') });
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setBusy(false);
      }
      return;
    }
    const level = c.kind === 'ai' ? c.level : null;
    if (mode === '4p') return startLocal4(level);
    newLocal2(level);
  };

  const join = async (code: string) => {
    setError(null);
    setBusy(true);
    try {
      const j = await joinByCode(code, displayName);
      if (j.mode === '2p') show({ s: 'play2', session: j.session });
      else show({ s: 'play4', session: j.session });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="app">
      {screen.s === 'home' && (
        <Home
          onPick={(mode) => {
            setError(null);
            setScreen({ s: 'mode', mode });
          }}
          onJoin={join}
          joining={busy}
          joinError={error}
          initialCode={initialCode}
          name={name}
          onName={updateName}
        />
      )}
      {screen.s === 'mode' && (
        <ModeScreen
          mode={screen.mode}
          settings={settings}
          onSettings={updateSettings}
          pick={pick}
          onPick={(p) => {
            setError(null);
            setPick(p);
          }}
          onBack={goHome}
          onStart={(c) => start(screen.mode, c)}
          busy={busy}
          error={error}
          name={name}
          onName={updateName}
        />
      )}
      {screen.s === 'setup2' && (
        <Setup
          settings={screen.settings}
          players={screen.level ? ['w'] : ['w', 'b']}
          handoff={!screen.level}
          onCancel={() => setScreen({ s: 'mode', mode: '2p' })}
          onDone={(c) => startLocal2(screen.level, screen.settings, c)}
        />
      )}
      {screen.s === 'matching' && (
        <Matching
          settings={screen.settings}
          status={screen.status}
          onCancel={() => {
            stopSearch.current();
            setScreen({ s: 'mode', mode: '2p' });
          }}
        />
      )}
      {screen.s === 'play2' && (
        <Play2
          key={sessionKey(screen.session)}
          session={screen.session}
          onMenu={goHome}
          onRematch={screen.again}
          onNewOpponent={findMatch}
        />
      )}
      {screen.s === 'play4' && (
        <Play4 key={sessionKey(screen.session)} session={screen.session} onMenu={goHome} onRematch={screen.again} />
      )}
    </div>
  );
}

const empty2 = (): Record<Color, SetupChoice> => ({
  w: { secretQueenId: null, agentTargetId: null, mines: [] },
  b: { secretQueenId: null, agentTargetId: null, mines: [] },
});

const keys = new WeakMap<object, number>();
let keySeq = 0;
function sessionKey(s: object) {
  if (!keys.has(s)) keys.set(s, ++keySeq);
  return keys.get(s)!;
}
