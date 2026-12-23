import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LEVEL_LABEL } from '../ai/client';
import {
  NAMES,
  ORDER,
  inCheck4,
  kingSq4,
  legalMoves4,
  type Kind4,
  type P4,
} from '../engine4/engine4';
import type { Session4 } from '../session/session4';
import { useStore } from '../session/store';
import { Board4 } from './Board4';
import { FlagIcon, FlipIcon, HomeIcon } from './icons';
import { Modal } from './Modal';
import { PieceGlyph } from './PieceGlyph';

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
  const logRef = useRef<HTMLDivElement>(null);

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

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight, behavior: 'smooth' });
  }, [state.log.length]);

  const moves = useMemo(() => (selected !== null && canAct ? legalMoves4(state, selected) : []), [state, selected, canAct]);
  const targets = useMemo(() => {
    const m = new Map<number, 'move' | 'capture'>();
    moves.forEach((mv) => m.set(mv.to, state.board[mv.to] ? 'capture' : 'move'));
    return m;
  }, [moves, state.board]);

  const marks = useMemo(() => {
    const m = new Map<number, string[]>();
    const add = (sq: number, c: string) => m.set(sq, [...(m.get(sq) ?? []), c]);
    if (state.lastMove) {
      add(state.lastMove.from, 'last');
      add(state.lastMove.to, 'last');
    }
    for (const c of ORDER) {
      if (state.alive[c] && inCheck4(state, c)) add(kingSq4(state.board, c), 'check');
    }
    return m;
  }, [state]);

  const onSquare = useCallback(
    (sq: number) => {
      if (!canAct) return;
      if (selected !== null && moves.some((m) => m.to === sq)) {
        session.move(selected, sq);
        setSelected(null);
        return;
      }
      const p = state.board[sq];
      if (p && p.color === turn) setSelected(sq === selected ? null : sq);
      else setSelected(null);
    },
    [canAct, selected, moves, state.board, turn, session],
  );

  const score = (c: P4) => state.captured[c].reduce((n, p) => n + POINTS[p.kind], 0);
  const myColor = snap.me;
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
          {toasts.map((t) => (
            <div key={t.id} className="toast">
              {t.text}
            </div>
          ))}
        </div>
        <Board4
          board={state.board}
          bottom={bottom}
          selected={selected}
          targets={targets}
          marks={marks}
          onSquare={onSquare}
        />
      </div>

      <aside className="panel">
        <div className="panel-head">
          <span className="brand">Chaos Chess · 4 players</span>
          <span className="muted small">
            {snap.kind === 'online' ? `Room ${snap.code}` : snap.kind === 'ai' ? `vs Computer (${LEVEL_LABEL[snap.level]})` : 'Same screen'}
          </span>
        </div>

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
          <div className="log" ref={logRef}>
            {state.log.length === 0 && <span className="muted small">Moves will appear here.</span>}
            {state.log.map((e, i) => (
              <div key={i} className={`log-entry${e.special ? ' special' : ''}`}>
                <span className={`turn-dot dot4-${e.color} xs`} />
                <span>{e.text}</span>
              </div>
            ))}
          </div>
        </div>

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
          <div className="grow" />
          {!over && !amOut ? (
            <button className="icon-btn" title="Resign" onClick={() => setDialog('resign')}>
              <FlagIcon />
            </button>
          ) : over ? (
            <button className="btn primary small" onClick={() => setOverOpen(true)}>
              Results
            </button>
          ) : null}
          <button className="icon-btn" title="Main menu" onClick={() => (over ? onMenu() : setDialog('menu'))}>
            <HomeIcon />
          </button>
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
          <ul className="plain-list">
            <li>Free-for-all: everyone plays against everyone. Turns go clockwise — Red, Blue, Yellow, Green.</li>
            <li>Pieces move as in normal chess. Castling works on each side; there is no en passant.</li>
            <li>Pawns promote to a queen when they reach the 8th rank — the far edge of the centre.</li>
            <li>A player who is checkmated or stalemated on their turn is out, and their pieces leave the board.</li>
            <li>The last king standing wins. Points show the value of the pieces each player has captured.</li>
          </ul>
          <div className="modal-actions">
            <button className="btn primary" onClick={() => setDialog(null)}>Got it</button>
          </div>
        </Modal>
      )}
      {over && overOpen && !dialog && (
        <Modal onClose={() => setOverOpen(false)}>
          <span className="eyebrow">Game over</span>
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
                  <span className="player-score">{score(c)} pts</span>
                </div>
              ))}
          </div>
          <div className="modal-actions">
            <button className="btn ghost" onClick={() => setOverOpen(false)}>View board</button>
            <button className={`btn ${onRematch ? 'ghost' : 'primary'}`} onClick={onMenu}>Main menu</button>
            {onRematch && <button className="btn primary" onClick={onRematch}>Play again</button>}
          </div>
        </Modal>
      )}
    </div>
  );
}

export function PieceRow({ color }: { color: P4 }) {
  return <PieceGlyph kind="K" color={color} className={`p4 p4-${color} mini`} />;
}
