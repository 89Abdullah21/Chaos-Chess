import { Fragment, useMemo, useState } from 'react';
import { LEVEL_LABEL, type Level } from '../ai/client';
import { initialBoard } from '../engine/engine';
import type { Settings } from '../engine/types';
import { createGame4 } from '../engine4/engine4';
import { CODE_LENGTH, parseCodeInput } from '../net/room';
import type { GameMode } from '../net/protocol';
import { Board } from './Board';
import { Board4 } from './Board4';
import { FourPlayerRules, HowToPlay, RULES } from './HowToPlay';
import { ComputerIcon, GlobeIcon, PeopleIcon, ScreenIcon } from './icons';

const LEVELS: Level[] = ['easy', 'medium', 'hard'];

/* ------------------------------------------------------------------ */
/* Home                                                                */
/* ------------------------------------------------------------------ */

const NO_MARKS = new Map<number, never>();
const noop = () => {};

/** The real board in its starting position, used as a still picture. */
function BoardPreview({ mode }: { mode: GameMode }) {
  const board2 = useMemo(() => initialBoard(), []);
  const board4 = useMemo(() => createGame4().board, []);
  return (
    <span className="mode-preview" aria-hidden>
      {mode === '2p' ? (
        <Board board={board2} lo={0} hi={7} />
      ) : (
        <Board4 board={board4} bottom="r" selected={null} targets={NO_MARKS} marks={NO_MARKS} onSquare={noop} />
      )}
    </span>
  );
}

export function Home({
  onPick,
  onJoin,
  joining,
  joinError,
  initialCode,
  name,
  onName,
}: {
  onPick: (m: GameMode) => void;
  onJoin: (code: string) => void;
  joining: boolean;
  joinError: string | null;
  initialCode: string;
  name: string;
  onName: (n: string) => void;
}) {
  const [code, setCode] = useState(initialCode);
  const ready = code.length === CODE_LENGTH;
  const invited = initialCode.length === CODE_LENGTH;

  const join = (
    <form
      className="card join-card"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready && !joining) onJoin(code);
      }}
    >
      <div className="join-head">
        <h2>{invited ? 'You’re invited to a game' : 'Join a friend'}</h2>
        <p className="muted small">{invited ? 'Add your name and join.' : 'Enter the room code they sent you.'}</p>
      </div>
      <input
        className="code-input"
        value={code}
        onChange={(e) => setCode(parseCodeInput(e.target.value))}
        placeholder="Room code"
        aria-label="Room code"
        autoComplete="off"
        spellCheck={false}
      />
      <NameField name={name} onName={onName} />
      <button className={`btn big${ready ? ' primary' : ''}`} disabled={!ready || joining} type="submit">
        {joining ? 'Joining…' : 'Join'}
      </button>
      {joinError && (
        <p className="error small" role="alert">
          {joinError}
        </p>
      )}
    </form>
  );

  return (
    <main className="menu">
      <header className="hero">
        <h1>Chaos Chess</h1>
        <p className="tagline">Chess with secrets, spies and a shrinking board.</p>
      </header>

      {invited && join}

      <div className="mode-grid">
        <button className="mode-card" onClick={() => onPick('2p')}>
          <BoardPreview mode="2p" />
          <span className="mode-title">2 players</span>
          <span className="mode-sub">Secret queens, sleeper agents, hidden mines and a collapsing board.</span>
        </button>
        <button className="mode-card" onClick={() => onPick('4p')}>
          <BoardPreview mode="4p" />
          <span className="mode-title">4 players</span>
          <span className="mode-sub">Classic rules, everyone for themselves. Last king standing wins.</span>
        </button>
      </div>

      {!invited && join}
    </main>
  );
}

export function NameField({ name, onName }: { name: string; onName: (n: string) => void }) {
  return (
    <input
      className="name-input"
      value={name}
      maxLength={20}
      onChange={(e) => onName(e.target.value)}
      placeholder="Your name"
      aria-label="Your name"
    />
  );
}

/* ------------------------------------------------------------------ */
/* Mode options: who to play, and with which rules                     */
/* ------------------------------------------------------------------ */

export type StartChoice =
  | { kind: 'ai'; level: Level }
  | { kind: 'local' }
  /** A stranger looking for the same rules (2 players only). */
  | { kind: 'match' }
  | { kind: 'online' };

/** What is currently selected on the mode screen. Kept by the app so it survives going back. */
export interface OpponentPick {
  kind: StartChoice['kind'];
  level: Level;
}

export function ModeScreen({
  mode,
  settings,
  onSettings,
  pick,
  onPick,
  onBack,
  onStart,
  busy,
  error,
  name,
  onName,
}: {
  mode: GameMode;
  settings: Settings;
  onSettings: (s: Settings) => void;
  pick: OpponentPick;
  onPick: (p: OpponentPick) => void;
  onBack: () => void;
  onStart: (c: StartChoice) => void;
  busy: boolean;
  error: string | null;
  name: string;
  onName: (n: string) => void;
}) {
  const two = mode === '2p';
  // Matchmaking is for two players; the choice may linger from that screen.
  const kind = !two && pick.kind === 'match' ? 'online' : pick.kind;
  const opponents = [
    {
      kind: 'ai',
      icon: ComputerIcon,
      title: 'Computer',
      sub: two ? 'You play White' : 'You play Red against three computers',
    },
    ...(two
      ? [{ kind: 'match', icon: PeopleIcon, title: 'Random opponent', sub: 'Meet a player online who picked the same rules' } as const]
      : []),
    {
      kind: 'online',
      icon: GlobeIcon,
      title: 'Friends online',
      sub: 'Create a room and share its code',
    },
    {
      kind: 'local',
      icon: ScreenIcon,
      title: 'Same screen',
      sub: two ? 'Pass one device back and forth' : 'Four players share one device',
    },
  ] as const;

  const start = () => onStart(kind === 'ai' ? { kind, level: pick.level } : { kind });

  return (
    <main className="menu">
      <div className="screen-head">
        <button className="btn ghost small" onClick={onBack}>
          ← Back
        </button>
        <h1>{two ? '2 players' : '4 players'}</h1>
        <span />
      </div>

      <div className="mode-layout">
        <section className="card menu-card opponent-card">
          {two && (
            <div className="field">
              <h2>Game type</h2>
              <div className="segmented fill">
                {[false, true].map((random) => (
                  <button
                    key={String(random)}
                    className={settings.randomStart === random ? 'active' : ''}
                    aria-pressed={settings.randomStart === random}
                    disabled={busy}
                    onClick={() => onSettings({ ...settings, randomStart: random })}
                  >
                    {random ? 'Random pieces' : 'Classic setup'}
                  </button>
                ))}
              </div>
              <p className="muted small">
                {settings.randomStart
                  ? 'The back-row pieces are shuffled differently every game, the same way for both players. No castling.'
                  : 'Pieces start on their usual squares.'}
              </p>
            </div>
          )}
          <h2>Play against</h2>
          <div className="opponents">
            {opponents.map((o) => (
              <button
                key={o.kind}
                className={`opponent${kind === o.kind ? ' active' : ''}`}
                aria-pressed={kind === o.kind}
                disabled={busy}
                onClick={() => onPick({ ...pick, kind: o.kind })}
              >
                <o.icon size={20} />
                <span className="rule-text">
                  <span className="rule-title">{o.title}</span>
                  <span className="rule-short">{o.sub}</span>
                </span>
                <span className="radio" aria-hidden />
              </button>
            ))}
          </div>
          {kind === 'ai' && (
            <div className="field">
              <span className="field-label">Difficulty</span>
              <div className="segmented fill">
                {LEVELS.map((l) => (
                  <button
                    key={l}
                    className={pick.level === l ? 'active' : ''}
                    aria-pressed={pick.level === l}
                    onClick={() => onPick({ ...pick, level: l })}
                  >
                    {LEVEL_LABEL[l]}
                  </button>
                ))}
              </div>
            </div>
          )}
          {(kind === 'online' || kind === 'match') && (
            <div className="field">
              <span className="field-label">{kind === 'match' ? 'Name your opponent will see' : 'Name your friends will see'}</span>
              <NameField name={name} onName={onName} />
            </div>
          )}
        </section>

        {two ? (
          <RulesCard settings={settings} onChange={onSettings} />
        ) : (
          <section className="card menu-card side-card">
            <h2>How it works</h2>
            <FourPlayerRules />
          </section>
        )}

        <div className="start-bar">
          {error && (
            <p className="error small" role="alert">
              {error}
            </p>
          )}
          <button className="btn primary big wide" disabled={busy} onClick={start}>
            {kind === 'match' ? 'Find opponent' : kind === 'online' ? (busy ? 'Creating room…' : 'Create room') : 'Start game'}
          </button>
        </div>
      </div>
    </main>
  );
}

/* ------------------------------------------------------------------ */
/* Chaos rule toggles                                                  */
/* ------------------------------------------------------------------ */

export function RulesCard({ settings, onChange }: { settings: Settings; onChange: (s: Settings) => void }) {
  const [help, setHelp] = useState(false);

  const toggle = (key: (typeof RULES)[number]['key']) => {
    const next = { ...settings, [key]: !settings[key] };
    if (key === 'sleeperAgent' && !next.sleeperAgent) next.spyHunt = false;
    if (key === 'spyHunt' && next.spyHunt) next.sleeperAgent = true;
    onChange(next);
  };

  return (
    <section className="card menu-card side-card">
      <div className="card-head">
        <h2>Chaos rules</h2>
        <button className="link" onClick={() => setHelp(true)}>
          How to play
        </button>
      </div>
      <div className="rule-toggles">
        {RULES.map((r) => {
          const on = settings[r.key];
          return (
            <Fragment key={r.key}>
              <button className={`rule-toggle${on ? ' on' : ''}`} onClick={() => toggle(r.key)} aria-pressed={on}>
                <r.icon size={20} />
                <span className="rule-text">
                  <span className="rule-title">{r.title}</span>
                  <span className="rule-short">{r.short}</span>
                </span>
                <span className="switch" aria-hidden>
                  <span />
                </span>
              </button>
              {r.key === 'shrink' && on && (
                <div className="interval">
                  <span>Every</span>
                  <div className="segmented">
                    {[6, 8, 10, 12].map((n) => (
                      <button
                        key={n}
                        className={settings.shrinkEvery === n ? 'active' : ''}
                        aria-pressed={settings.shrinkEvery === n}
                        onClick={() => onChange({ ...settings, shrinkEvery: n })}
                      >
                        {n}
                      </button>
                    ))}
                  </div>
                  <span>moves</span>
                </div>
              )}
            </Fragment>
          );
        })}
      </div>
      {help && <HowToPlay onClose={() => setHelp(false)} />}
    </section>
  );
}
