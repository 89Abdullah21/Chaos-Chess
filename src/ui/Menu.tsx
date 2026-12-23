import { useState } from 'react';
import { LEVEL_LABEL, type Level } from '../ai/client';
import type { Settings } from '../engine/types';
import { CODE_LENGTH, normalizeCode } from '../net/room';
import type { GameMode } from '../net/protocol';
import { HowToPlay, RULES } from './HowToPlay';
import { PieceGlyph } from './PieceGlyph';

/* ------------------------------------------------------------------ */
/* Home                                                                */
/* ------------------------------------------------------------------ */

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

  return (
    <div className="home">
      <header className="hero">
        <div className="hero-mark">
          <PieceGlyph kind="Q" color="w" />
          <PieceGlyph kind="K" color="b" />
        </div>
        <h1>Chaos Chess</h1>
        <p className="tagline">Chess with secrets, spies and a shrinking board — or four players at once.</p>
      </header>

      <div className="mode-grid">
        <button className="mode-card" onClick={() => onPick('2p')}>
          <div className="mode-art two">
            <PieceGlyph kind="K" color="w" />
            <PieceGlyph kind="K" color="b" />
          </div>
          <div className="mode-title">2 Players</div>
          <div className="mode-sub">Chaos rules: collapsing board, secret queen, spies and hidden mines.</div>
        </button>
        <button className="mode-card" onClick={() => onPick('4p')}>
          <div className="mode-art four">
            {(['r', 'b', 'y', 'g'] as const).map((c) => (
              <PieceGlyph key={c} kind="K" color={c} className={`p4 p4-${c}`} />
            ))}
          </div>
          <div className="mode-title">4 Players</div>
          <div className="mode-sub">Classic free-for-all on the cross-shaped board. Last king standing wins.</div>
        </button>
      </div>

      <form
        className="card join-card"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready && !joining) onJoin(code);
        }}
      >
        <div className="join-head">
          <h3>Have a room code?</h3>
          <span className="muted small">Join a friend's game</span>
        </div>
        <div className="join-row">
          <input
            className="code-input"
            value={code}
            onChange={(e) => setCode(normalizeCode(e.target.value))}
            placeholder="ROOM CODE"
            aria-label="Room code"
            autoComplete="off"
            spellCheck={false}
          />
          <NameField name={name} onName={onName} />
        </div>
        {ready && (
          <button className="btn primary big join-btn" disabled={joining} type="submit">
            {joining ? 'Joining…' : 'Join room'}
          </button>
        )}
        {joinError && <p className="error small">{joinError}</p>}
      </form>
    </div>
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
/* Mode options: computer or friends                                   */
/* ------------------------------------------------------------------ */

export type StartChoice =
  | { kind: 'ai'; level: Level }
  | { kind: 'local' }
  | { kind: 'online' };

export function ModeScreen({
  mode,
  settings,
  onSettings,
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
  onBack: () => void;
  onStart: (c: StartChoice) => void;
  busy: boolean;
  error: string | null;
  name: string;
  onName: (n: string) => void;
}) {
  const [level, setLevel] = useState<Level>('medium');

  return (
    <div className="home">
      <div className="screen-head">
        <button className="btn ghost small" onClick={onBack}>
          ← Back
        </button>
        <h2>{mode === '2p' ? '2 Players' : '4 Players'}</h2>
        <span />
      </div>

      <section className="card choice-card">
        <div className="choice-head">
          <h3>Play vs Computer</h3>
          <span className="muted small">{mode === '2p' ? 'You play White' : 'You play Red against three computers'}</span>
        </div>
        <div className="level-grid">
          {(['easy', 'medium', 'hard'] as Level[]).map((l) => (
            <button key={l} className={`level${level === l ? ' active' : ''}`} onClick={() => setLevel(l)}>
              <span className="level-name">{LEVEL_LABEL[l]}</span>
              <span className="level-bars" aria-hidden>
                {[0, 1, 2].map((i) => (
                  <span key={i} className={i <= ['easy', 'medium', 'hard'].indexOf(l) ? 'on' : ''} />
                ))}
              </span>
            </button>
          ))}
        </div>
        <button className="btn primary big wide" onClick={() => onStart({ kind: 'ai', level })}>
          Play vs Computer
        </button>
      </section>

      <section className="card choice-card">
        <div className="choice-head">
          <h3>Play with Friends</h3>
          <span className="muted small">Online with a room code, or pass one device around</span>
        </div>
        <div className="friend-grid">
          <div className="friend-online">
            <NameField name={name} onName={onName} />
            <button className="btn primary big" disabled={busy} onClick={() => onStart({ kind: 'online' })}>
              {busy ? 'Creating room…' : 'Create online room'}
            </button>
          </div>
          <button className="btn big" onClick={() => onStart({ kind: 'local' })}>
            Same screen
          </button>
        </div>
        {error && <p className="error small">{error}</p>}
      </section>

      {mode === '2p' && <RulesCard settings={settings} onChange={onSettings} />}
    </div>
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
    <section className="card rules-card">
      <div className="card-head">
        <h3>Chaos rules</h3>
        <button className="link" onClick={() => setHelp(true)}>
          How to play
        </button>
      </div>
      <div className="rule-toggles">
        {RULES.map((r) => {
          const on = settings[r.key];
          return (
            <button
              key={r.key}
              className={`rule-toggle${on ? ' on' : ''}`}
              onClick={() => toggle(r.key)}
              aria-pressed={on}
            >
              <span className="rule-icon">
                <r.icon size={18} />
              </span>
              <span className="rule-text">
                <span className="rule-title">{r.title}</span>
                <span className="rule-short">{r.short}</span>
              </span>
              <span className="switch" aria-hidden>
                <span />
              </span>
            </button>
          );
        })}
      </div>

      <div className={`interval${settings.shrink ? '' : ' disabled'}`}>
        <span className="muted">Board collapses every</span>
        <div className="segmented">
          {[6, 8, 10, 12].map((n) => (
            <button
              key={n}
              className={settings.shrinkEvery === n ? 'active' : ''}
              onClick={() => onChange({ ...settings, shrinkEvery: n })}
              disabled={!settings.shrink}
            >
              {n}
            </button>
          ))}
        </div>
        <span className="muted">moves</span>
      </div>
      {help && <HowToPlay onClose={() => setHelp(false)} />}
    </section>
  );
}
