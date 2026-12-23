import { useEffect, useState, type ReactNode } from 'react';
import { LEVEL_LABEL, type Level } from '../ai/client';
import type { SetupChoice } from '../engine/types';
import { NAMES } from '../engine4/engine4';
import type { Session2 } from '../session/session2';
import type { HostSession4, Session4 } from '../session/session4';
import { useStore } from '../session/store';
import { Game2 } from './Game2';
import { Game4 } from './Game4';
import { CheckIcon } from './icons';
import { Setup } from './Setup';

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
    <div className="handoff">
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
/* 2 players: room → secret setup → game                               */
/* ------------------------------------------------------------------ */

export function Play2({ session, onMenu, onRematch }: { session: Session2; onMenu: () => void; onRematch?: () => void }) {
  const snap = useStore(session);
  const s = snap.settings;
  const needsSetup = s.secretQueen || s.sleeperAgent || s.mines;

  // No secret rules: nothing to choose, so lock in straight away.
  useEffect(() => {
    if (snap.phase === 'setup' && !needsSetup) session.submitSetup({ secretQueenId: null, agentTargetId: null, mines: [] });
  }, [snap.phase, needsSetup, session]);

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
        {!snap.oppConnected && snap.code && <RoomCode code={snap.code} />}
      </Waiting>
    );
  }
  if (!snap.state) return null;
  return <Game2 session={session} onMenu={onMenu} onRematch={onRematch} />;
}

/* ------------------------------------------------------------------ */
/* 4 players: lobby → game                                             */
/* ------------------------------------------------------------------ */

export function Play4({ session, onMenu, onRematch }: { session: Session4; onMenu: () => void; onRematch?: () => void }) {
  const snap = useStore(session);
  if (snap.phase === 'game' && snap.state) return <Game4 session={session} onMenu={onMenu} onRematch={onRematch} />;

  const host = snap.role === 'host';
  const joined = snap.seats.filter((s) => s.kind === 'guest').length;
  return (
    <div className="home">
      <div className="screen-head">
        <button className="btn ghost small" onClick={onMenu}>
          ← Leave
        </button>
        <h2>4-player room</h2>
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
      {host ? (
        <div className="card choice-card">
          <div className="choice-head">
            <h3>Start the game</h3>
            <span className="muted small">
              {3 - joined > 0 ? `${3 - joined} empty seat${3 - joined > 1 ? 's' : ''} will be played by computers.` : 'All seats are taken.'}
            </span>
          </div>
          {3 - joined > 0 && (
            <div className="segmented">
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
          <button className="btn primary big wide" onClick={() => session.start?.()}>
            Start game
          </button>
        </div>
      ) : (
        <p className="muted center">
          You are {NAMES[snap.me!]}. Waiting for the host to start the game…
        </p>
      )}
    </div>
  );
}
