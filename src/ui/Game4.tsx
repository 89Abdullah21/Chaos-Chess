import { useCallback, useEffect, useMemo, useState } from 'react';
import { LEVEL_LABEL } from '../ai/client';
import {
  NAMES,
  ORDER,
  inCheck4,
  kingSq4,
  legalMoves4,
  type Kind4,
  type P4,
  type State4,
} from '../engine4/engine4';
import type { Session4 } from '../session/session4';
import { useStore } from '../session/store';
import { Board4 } from './Board4';
import { FlagIcon, FlipIcon, HomeIcon, MuteIcon, SoundIcon } from './icons';
import { cues4 } from './cues';
import { ChatPreview, GroupChat, GroupChatButton } from './Chat';
import { GroupVoiceBar, GroupVoiceButton } from './Voice';
import { play, setSoundOn, useGameSounds, useSoundOn } from './sound';
import { MoveTable, ReplayBar, useReplay } from './Replay';
import { moveNumberAt, rows4 } from './moveRows';
import { FourPlayerRules } from './HowToPlay';
import { Modal } from './Modal';

const POINTS: Record<Kind4, number> = { P: 1, N: 3, B: 3, R: 5, Q: 9, K: 20 };

interface Toast {
  id: number;
  text: string;
}
let toastId = 0;

export function Game4({
  session,
  onMenu,
  onRematch,
}: {
  session: Session4;
  onMenu: () => void;
  onRematch?: () => void;
}) {
  const snap = useStore(session);
  const state = snap.state!;
  const local = snap.kind === 'local';
  const over = !!state.result;
  const turn = state.turn;
  const turnSeat = snap.seats.find((s) => s.color === turn);
  const humanTurn = turnSeat?.kind !== 'ai';
  const canAct = !over && humanTurn && (local || snap.me === turn) && !snap.thinking;

  const [selected, setSelected] = useState<number | null>(null);
  const [bottom, setBottom] = useState<P4>(snap.me ?? 'r');
  const [dialog, setDialog] = useState<'resign' | 'menu' | 'help' | null>(null);
  const [overOpen, setOverOpen] = useState(true);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const soundOn = useSoundOn();
  const myColor = snap.me;
  const selfMoved = useCallback((before: State4) => local || before.turn === myColor, [local, myColor]);
  useGameSounds(state, cues4, selfMoved);

  const { chat, voice } = session;
  const [chatOpen, setChatOpen] = useState(false);
  const company = snap.connected && snap.seats.some((s) => s.color !== myColor && (s.kind === 'guest' || s.kind === 'host'));
  const resultsOpen = over && overOpen && !dialog;
  const voiceBar = voice && <GroupVoiceBar call={voice} seats={snap.seats} me={myColor!} />;

  // The board can show any earlier position; the game itself carries on underneath.
  const positions = session.positions;
  const replay = useReplay(positions.length, (from, to) => {
    setSelected(null);
    setOverOpen(false);
    if (to === from + 1) play(cues4(positions[from], positions[to]), selfMoved(positions[from]));
    else play(['move']);
  });
  const live = replay.live;
  const shown = live ? state : positions[replay.index];
  const canPlay = canAct && live;
  const rows = useMemo(() => rows4(state.log, positions), [state.log, positions]);
  const moveNo = moveNumberAt(rows, replay.index);

  useEffect(() => setSelected(null), [state.ply, turn]);
  useEffect(() => {
    if (over) setOverOpen(true);
  }, [over]);

  useEffect(() => {
    const fresh = state.events.filter((e) => e.kind === 'out').map((e) => ({ id: ++toastId, text: e.text }));
    if (!fresh.length) return;
    setToasts((t) => [...t, ...fresh].slice(-3));
    fresh.forEach((t) => setTimeout(() => setToasts((all) => all.filter((x) => x.id !== t.id)), 3200));
  }, [state.eventSeq, state.events]);

  useEffect(() => {
    if (snap.notice) {
      const t = { id: ++toastId, text: snap.notice };
      setToasts((all) => [...all, t].slice(-3));
      setTimeout(() => setToasts((all) => all.filter((x) => x.id !== t.id)), 3500);
    }
  }, [snap.notice]);

  const moves = useMemo(() => (selected !== null && canPlay ? legalMoves4(state, selected) : []), [state, selected, canPlay]);
  const targets = useMemo(() => {
    const m = new Map<number, 'move' | 'capture'>();
    moves.forEach((mv) => m.set(mv.to, state.board[mv.to] ? 'capture' : 'move'));
    return m;
  }, [moves, state.board]);

  const marks = useMemo(() => {
    const m = new Map<number, string[]>();
    const add = (sq: number, c: string) => m.set(sq, [...(m.get(sq) ?? []), c]);
    if (shown.lastMove) {
      add(shown.lastMove.from, 'last');
      add(shown.lastMove.to, 'last');
    }
    for (const c of ORDER) {
      if (shown.alive[c] && inCheck4(shown, c)) add(kingSq4(shown.board, c), 'check');
    }
    return m;
  }, [shown]);

  const onSquare = useCallback(
    (sq: number) => {
      if (!canPlay) return;
      if (selected !== null && moves.some((m) => m.to === sq)) {
        session.move(selected, sq);
        setSelected(null);
        return;
      }
      const p = state.board[sq];
      if (p && p.color === turn) setSelected(sq === selected ? null : sq);
      else setSelected(null);
    },
    [canPlay, selected, moves, state.board, turn, session],
  );

  const score = (c: P4) => state.captured[c].reduce((n, p) => n + POINTS[p.kind], 0);
  const asked = !!snap.seats.find((s) => s.color === myColor)?.rematch;
  const amOut = myColor ? !state.alive[myColor] : false;

  const statusOf = (c: P4) => {
    if (state.result?.winner === c) return 'Winner';
    if (!state.alive[c]) return 'Out';
    if (c === turn && !over) {
      const seat = snap.seats.find((s) => s.color === c);
      return seat?.kind === 'ai' ? 'Thinking…' : 'To move';
    }
    return inCheck4(state, c) ? 'In check' : '';
  };

  let title: string;
  if (over) title = state.result!.winner ? (state.result!.winner === myColor ? 'You win!' : `${NAMES[state.result!.winner]} wins`) : 'Draw';
  else if (amOut) title = 'You are out';
  else if (!local && turn === myColor) title = 'Your move';
  else title = `${NAMES[turn]} to move`;

  return (
    <div className="layout">
      <div className="board-wrap">
        <div className="toasts" aria-live="polite">
          {snap.kind === 'online' && !snap.connected && <div className="toast toast-mine">Disconnected from the host</div>}
          {chat && !chatOpen && <ChatPreview chat={chat} />}
          {toasts.map((t) => (
            <div key={t.id} className="toast">
              {t.text}
            </div>
          ))}
        </div>
        <Board4
          board={shown.board}
          bottom={bottom}
          selected={selected}
          targets={targets}
          marks={marks}
          onSquare={onSquare}
        />
      </div>

      <aside className="panel">
        <div className="panel-head">
          <button className="btn" onClick={() => (over ? onMenu() : setDialog('menu'))}>
            <HomeIcon size={17} /> Home
          </button>
          <span className="muted small">
            {snap.kind === 'online' ? `Room ${snap.code}` : snap.kind === 'ai' ? `vs Computer (${LEVEL_LABEL[snap.level]})` : 'Same screen'}
          </span>
          {voice && <GroupVoiceButton call={voice} disabled={!company} />}
        </div>

        {!resultsOpen && voiceBar}

        <div className={`panel-body${chatOpen ? ' chat-open' : ''}`}>
          <div className={`card turn-card${canAct && !local ? ' my-turn' : ''}`}>
            <span className={`turn-dot dot4-${turn}${snap.thinking ? ' pulse' : ''}`} />
            <div className="grow">
              <div className="turn-title">{title}</div>
              <div className="muted small">
                {over ? state.result!.reason : myColor ? `You play ${NAMES[myColor]}` : 'Pass the device each turn'}
              </div>
            </div>
            {!over && inCheck4(state, turn) && <span className="pill danger">Check</span>}
          </div>

          {chat && chatOpen && (
            <GroupChat chat={chat} offline={company ? null : 'Nobody else is connected.'} onClose={() => setChatOpen(false)} />
          )}

          <div className="card players">
            {ORDER.map((c) => {
              const seat = snap.seats.find((s) => s.color === c);
              const st = statusOf(c);
              return (
                <div key={c} className={`player-row${c === turn && !over ? ' active' : ''}${!state.alive[c] ? ' out' : ''}`}>
                  <span className={`turn-dot dot4-${c}`} />
                  <span className="grow">
                    <span className="player-name">
                      {seat?.name ?? NAMES[c]}
                      {c === myColor && snap.kind === 'online' ? ' (you)' : ''}
                    </span>
                    <span className="muted small"> · {NAMES[c]}</span>
                  </span>
                  {st && <span className={`player-status${st === 'In check' ? ' danger' : ''}`}>{st}</span>}
                  <span className="player-score" title="Points captured">{score(c)}</span>
                </div>
              );
            })}
          </div>

          <div className="card log-card">
            <MoveTable rows={rows} colors={ORDER} replay={replay} />
          </div>
        </div>

        <ReplayBar replay={replay} moveNo={moveNo} backLabel={over ? 'Final position' : !local && canAct ? 'Back to your move' : 'Back to game'} />

        <div className="toolbar">
          <button
            className="icon-btn"
            title="Rotate board"
            onClick={() => setBottom((b) => ORDER[(ORDER.indexOf(b) + 1) % 4])}
          >
            <FlipIcon />
          </button>
          <button className="icon-btn" title="Rules" onClick={() => setDialog('help')}>
            ?
          </button>
          <button
            className="icon-btn"
            title={soundOn ? 'Mute sounds' : 'Turn sounds on'}
            aria-pressed={soundOn}
            onClick={() => setSoundOn(!soundOn)}
          >
            {soundOn ? <SoundIcon /> : <MuteIcon />}
          </button>
          {chat && <GroupChatButton chat={chat} open={chatOpen} onToggle={() => setChatOpen((o) => !o)} />}
          <div className="grow" />
          {!over && !amOut ? (
            <button className="btn" onClick={() => setDialog('resign')}>
              <FlagIcon size={16} /> Resign
            </button>
          ) : over ? (
            <button className="btn primary small" onClick={() => setOverOpen(true)}>
              Results
            </button>
          ) : null}
        </div>
      </aside>

      {dialog === 'resign' && (
        <Modal onClose={() => setDialog(null)} tone="danger">
          <h3>Resign{local ? ` as ${NAMES[turn]}` : ''}?</h3>
          <p className="muted">Your pieces leave the board and the game goes on without you.</p>
          <div className="modal-actions">
            <button className="btn ghost" onClick={() => setDialog(null)}>Cancel</button>
            <button className="btn danger" onClick={() => { setDialog(null); session.resign(); }}>Resign</button>
          </div>
        </Modal>
      )}
      {dialog === 'menu' && (
        <Modal onClose={() => setDialog(null)}>
          <h3>Leave this game?</h3>
          <p className="muted">
            {snap.role === 'host'
              ? 'You are the host — leaving ends the game for everyone.'
              : snap.kind === 'online'
                ? 'A computer will take over your pieces.'
                : 'The current game will be lost.'}
          </p>
          <div className="modal-actions">
            <button className="btn ghost" onClick={() => setDialog(null)}>Stay</button>
            <button className="btn danger" onClick={onMenu}>Leave</button>
          </div>
        </Modal>
      )}
      {dialog === 'help' && (
        <Modal onClose={() => setDialog(null)} wide>
          <h2>Four-player chess</h2>
          <FourPlayerRules />
          <div className="modal-actions">
            <button className="btn primary" onClick={() => setDialog(null)}>Got it</button>
          </div>
        </Modal>
      )}
      {resultsOpen && (
        <Modal onClose={() => setOverOpen(false)}>
          <span className="eyebrow results">Game over</span>
          <h2 className="result-title">{title}</h2>
          <p className="muted">{state.result!.reason}</p>
          <div className="final-standings">
            {[...ORDER]
              .sort((a, b) => (state.result!.winner === a ? -1 : state.result!.winner === b ? 1 : state.out.indexOf(b) - state.out.indexOf(a)))
              .map((c, i) => (
                <div key={c} className="player-row">
                  <span className="muted small">{i + 1}.</span>
                  <span className={`turn-dot dot4-${c}`} />
                  <span className="grow">{snap.seats.find((s) => s.color === c)?.name ?? NAMES[c]}</span>
                  {snap.seats.find((s) => s.color === c)?.rematch && <span className="player-status">Wants a rematch</span>}
                  <span className="player-score">{score(c)} pts</span>
                </div>
              ))}
          </div>
          {snap.role === 'guest' && (!snap.connected || asked) && (
            <p className="muted center" role="status">
              {snap.connected ? 'Waiting for the host to start the rematch…' : 'The host closed the room.'}
            </p>
          )}
          {voiceBar}
          <div className="modal-actions">
            <button className="btn ghost" onClick={() => setOverOpen(false)}>Review game</button>
            {chat && <GroupChatButton chat={chat} open={false} label onToggle={() => { setOverOpen(false); setChatOpen(true); }} />}
            <button className="btn ghost" onClick={onMenu}>Main menu</button>
            <button
              className="btn primary"
              disabled={snap.role === 'guest' && (!snap.connected || asked)}
              onClick={() => (onRematch ? onRematch() : session.requestRematch?.())}
            >
              {snap.role === 'guest' ? 'Ask for rematch' : 'Rematch'}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
