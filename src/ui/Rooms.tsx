import { useEffect, useState, type ReactNode } from 'react';
import { LEVEL_LABEL, type Level } from '../ai/client';
import type { Settings, SetupChoice } from '../engine/types';
import { NAMES } from '../engine4/engine4';
import type { Session2 } from '../session/session2';
import type { MatchStatus } from '../session/match';
import type { HostSession4, Session4 } from '../session/session4';
import { useStore } from '../session/store';
import { Game2 } from './Game2';
import { Game4 } from './Game4';
import { CheckIcon } from './icons';
import { RULES } from './HowToPlay';
import { Setup } from './Setup';
import { GroupChat, GroupChatButton } from './Chat';
import { GroupVoiceBar, GroupVoiceButton, VoiceBar } from './Voice';

/* ------------------------------------------------------------------ */
/* Room code display                                                   */
/* ------------------------------------------------------------------ */

export function RoomCode({ code }: { code: string }) {
  const [copied, setCopied] = useState<'code' | 'link' | null>(null);
  const link = `${location.origin}${location.pathname}?join=${code}`;
  const copy = async (what: 'code' | 'link') => {
    try {
      await navigator.clipboard.writeText(what === 'code' ? code : link);
      setCopied(what);
      setTimeout(() => setCopied(null), 1600);
    } catch {
      /* clipboard blocked — the code is on screen anyway */
    }
  };
  return (
    <div className="room-code">
      <span className="eyebrow">Room code</span>
      <div className="code-tiles" aria-label={`Room code ${code}`}>
        {code.split('').map((ch, i) => (
          <span key={i}>{ch}</span>
        ))}
      </div>
      <div className="row center-row">
        <button className="btn small" onClick={() => copy('code')}>
          {copied === 'code' ? <CheckIcon size={15} /> : null} {copied === 'code' ? 'Copied' : 'Copy code'}
        </button>
        <button className="btn small ghost" onClick={() => copy('link')}>
          {copied === 'link' ? <CheckIcon size={15} /> : null} {copied === 'link' ? 'Copied' : 'Copy invite link'}
        </button>
      </div>
    </div>
  );
}

function Waiting({ title, body, children, onLeave }: { title: string; body: string; children?: ReactNode; onLeave: () => void }) {
  return (
    <div className="handoff menu-theme">
      <div className="handoff-card wide">
        <div className="spinner" aria-hidden />
        <h2>{title}</h2>
        <p className="muted">{body}</p>
        {children}
        <div className="handoff-actions">
          <button className="btn ghost" onClick={onLeave}>
            Leave room
          </button>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Matchmaking                                                         */
/* ------------------------------------------------------------------ */

export function Matching({ settings, status, onCancel }: { settings: Settings; status: MatchStatus; onCancel: () => void }) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const start = Date.now();
    const t = setInterval(() => setSeconds(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(t);
  }, []);
  const rules = [
    settings.randomStart ? 'Random pieces' : 'Classic setup',
    ...RULES.filter((r) => settings[r.key]).map((r) => (r.key === 'shrink' ? `${r.title} (${settings.shrinkEvery} moves)` : r.title)),
  ];
  const [title, body] = {
    seeking: [
      'Finding an opponent',
      seconds < 30
        ? 'Looking for a player who picked the same rules.'
        : 'Nobody with these rules yet. Keep this page open, or cancel and try other rules.',
    ],
    connecting: ['Opponent found', 'Connecting you both…'],
    offline: ['Can’t reach matchmaking', 'Check your internet connection. We’ll keep trying.'],
  }[status];
  return (
    <div className="handoff menu-theme">
      <div className="handoff-card wide">
        <div className="spinner" aria-hidden />
        <h2 role="status">{title}</h2>
        <p className="muted">{body}</p>
        <p className="match-time">
          {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
        </p>
        <ul className="match-rules" aria-label="Your rules">
          {rules.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
        <div className="handoff-actions">
          <button className="btn ghost" onClick={onCancel}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 2 players: room → secret setup → game                               */
/* ------------------------------------------------------------------ */

export function Play2({
  session,
  onMenu,
  onRematch,
  onNewOpponent,
}: {
  session: Session2;
  onMenu: () => void;
  onRematch?: () => void;
  /** Matched games only: look for someone else. */
  onNewOpponent?: () => void;
}) {
  const snap = useStore(session);
  const s = snap.settings;
  const needsSetup = s.secretQueen || s.sleeperAgent || s.mines;

  useEffect(() => void window.scrollTo(0, 0), [snap.phase]);

  // No secret rules: nothing to choose, so lock in straight away.
  useEffect(() => {
    if (snap.phase === 'setup' && !needsSetup) session.submitSetup({ secretQueenId: null, agentTargetId: null, mines: [] });
  }, [snap.phase, needsSetup, session]);

  // A call carries on while both players choose their secrets for a rematch.
  const voiceBar = session.voice && <VoiceBar voice={session.voice} name={snap.oppName ?? 'Opponent'} />;

  if (snap.matched && !snap.oppConnected && snap.phase !== 'game') {
    return (
      <div className="handoff menu-theme">
        <div className="handoff-card">
          <h2>Your opponent left</h2>
          <p className="muted">They left before the game started.</p>
          <div className="handoff-actions">
            <button className="btn primary big" onClick={onNewOpponent}>
              Find another opponent
            </button>
            <button className="btn ghost" onClick={onMenu}>
              Main menu
            </button>
          </div>
        </div>
      </div>
    );
  }
  if (snap.phase === 'waiting') {
    return (
      <Waiting title="Waiting for a friend" body="Share this code. When your friend enters it, the game begins." onLeave={onMenu}>
        <RoomCode code={snap.code!} />
      </Waiting>
    );
  }
  if (snap.phase === 'setup') {
    if (!needsSetup) return null;
    return (
      <Setup
        settings={s}
        players={[snap.me!]}
        handoff={false}
        banner={voiceBar}
        onCancel={onMenu}
        onDone={(c) => session.submitSetup(c[snap.me!] as SetupChoice)}
      />
    );
  }
  if (snap.phase === 'ready') {
    return (
      <Waiting
        title={snap.oppConnected ? `Waiting for ${snap.oppName ?? 'your opponent'}` : 'Your friend left the room'}
        body={snap.oppConnected ? 'Your secrets are locked in. The game starts when they finish choosing theirs.' : 'Share the code again to invite someone else.'}
        onLeave={onMenu}
      >
        {voiceBar}
        {!snap.oppConnected && snap.code && <RoomCode code={snap.code} />}
      </Waiting>
    );
  }
  if (!snap.state) return null;
  return <Game2 session={session} onMenu={onMenu} onRematch={onRematch} onNewOpponent={onNewOpponent} />;
}

/* ------------------------------------------------------------------ */
/* 4 players: lobby → game                                             */
/* ------------------------------------------------------------------ */

export function Play4({ session, onMenu, onRematch }: { session: Session4; onMenu: () => void; onRematch?: () => void }) {
  const snap = useStore(session);
  const [chatOpen, setChatOpen] = useState(false);
  useEffect(() => void window.scrollTo(0, 0), [snap.phase]);
  if (snap.phase === 'game' && snap.state) return <Game4 session={session} onMenu={onMenu} onRematch={onRematch} />;

  const host = snap.role === 'host';
  const joined = snap.seats.filter((s) => s.kind === 'guest').length;
  const { chat, voice } = session;
  const company = snap.connected && joined > 0;
  return (
    <main className="menu narrow">
      <div className="screen-head">
        <button className="btn" onClick={onMenu}>
          ← Leave
        </button>
        <h1>4-player room</h1>
        <span />
      </div>
      {snap.code && (
        <div className="card">
          <RoomCode code={snap.code} />
        </div>
      )}
      {!snap.connected && <p className="error">The host closed the room.</p>}
      <div className="card players">
        {snap.seats.map((s) => (
          <div key={s.color} className="player-row">
            <span className={`turn-dot dot4-${s.color}`} />
            <span className="grow">
              <span className="player-name">{s.kind === 'open' ? <span className="muted">Waiting for a player…</span> : s.name}</span>
              <span className="muted small"> · {NAMES[s.color]}</span>
            </span>
            {s.color === snap.me && <span className="player-status">You</span>}
            {s.kind === 'host' && s.color !== snap.me && <span className="player-status">Host</span>}
          </div>
        ))}
      </div>
      {chat && voice && (
        <div className="lobby-social">
          <GroupVoiceBar call={voice} seats={snap.seats} me={snap.me!} />
          <GroupVoiceButton call={voice} disabled={!company} />
          <GroupChatButton chat={chat} open={chatOpen} label onToggle={() => setChatOpen((o) => !o)} />
        </div>
      )}
      {chat && chatOpen && (
        <GroupChat chat={chat} offline={company ? null : 'You can chat once someone joins.'} onClose={() => setChatOpen(false)} />
      )}
      {host ? (
        <div className="card menu-card">
          <div>
            <h2>Start the game</h2>
            <span className="muted small">
              {3 - joined > 0 ? `${3 - joined} empty seat${3 - joined > 1 ? 's' : ''} will be played by computers.` : 'All seats are taken.'}
            </span>
          </div>
          {3 - joined > 0 && (
            <div className="segmented fill">
              {(['easy', 'medium', 'hard'] as Level[]).map((l) => (
                <button
                  key={l}
                  className={snap.level === l ? 'active' : ''}
                  onClick={() => (session as HostSession4).setLevel(l)}
                >
                  {LEVEL_LABEL[l]}
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
        <p className="muted center">
          You are {NAMES[snap.me!]}. Waiting for the host to start the game…
        </p>
      )}
      {host && (
        <div className="start-bar">
          <button className="btn primary big wide" onClick={() => session.start?.()}>
            Start game
          </button>
        </div>
      )}
    </main>
  );
}
