import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AGENT_UNLOCK_MOVE,
  accusablePieces,
  agentAvailability,
  canAccuse,
  collapseWarning,
  colorName,
  fullMove,
  inCheck,
  isEdge,
  kingSquare,
  legalMoves,
  other,
  pliesToCollapse,
  sqName,
} from '../engine/engine';
import type { Color, GameEvent, GameState, Move, PromoKind } from '../engine/types';
import { LEVEL_LABEL } from '../ai/client';
import { OPPONENT_LEFT, type Session2 } from '../session/session2';
import { useStore } from '../session/store';
import { Board, type Badge, type BoardEffect, type TargetKind } from './Board';
import { describeId } from './describe';
import { HowToPlay } from './HowToPlay';
import {
  AgentIcon,
  ChatIcon,
  CollapseIcon,
  CrownIcon,
  EyeIcon,
  EyeOffIcon,
  FlagIcon,
  FlipIcon,
  HomeIcon,
  LockIcon,
  MineIcon,
  MuteIcon,
  SearchIcon,
  SoundIcon,
} from './icons';
import { Modal } from './Modal';
import { PieceGlyph } from './PieceGlyph';
import { cues2 } from './cues';
import { play, setSoundOn, useGameSounds, useSoundOn } from './sound';
import { Chat } from './Chat';
import { CallButton, VoiceBar } from './Voice';
import { MoveTable, ReplayBar, useReplay } from './Replay';
import { moveNumberAt, rows2 } from './moveRows';

type Dialog =
  | { kind: 'agent' }
  | { kind: 'accuse'; sq: number }
  | { kind: 'resign' }
  | { kind: 'draw' }
  | { kind: 'menu' }
  | { kind: 'help' };

interface Toast {
  id: number;
  kind: GameEvent['kind'] | 'chat';
  text: string;
}

let toastId = 0;
const COLORS = ['w', 'b'];
const NO_EFFECTS: BoardEffect[] = [];

export function Game2({
  session,
  onMenu,
  onRematch,
  onNewOpponent,
}: {
  session: Session2;
  onMenu: () => void;
  onRematch?: () => void;
  onNewOpponent?: () => void;
}) {
  const snap = useStore(session);
  const state = snap.state!;
  const local = snap.kind === 'local';
  const me: Color = snap.me ?? state.turn;
  const turn = state.turn;
  const over = !!state.result;
  const myTurn = !over && turn === me && !snap.thinking;
  const settings = state.settings;
  const anySecrets = settings.secretQueen || settings.sleeperAgent || settings.mines;

  const [showSecrets, setShowSecrets] = useState(!local);
  const [selected, setSelected] = useState<number | null>(null);
  const [accusing, setAccusing] = useState(false);
  const [promo, setPromo] = useState<Move | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [effects, setEffects] = useState<BoardEffect[]>([]);
  const [flipped, setFlipped] = useState(snap.me === 'b');
  const [overOpen, setOverOpen] = useState(true);
  const lastTurn = useRef(turn);
  const soundOn = useSoundOn();
  const selfMoved = useCallback((before: GameState) => local || before.turn === me, [local, me]);
  useGameSounds(state, cues2, selfMoved);

  // The board can show any earlier position; the game itself carries on underneath.
  const positions = session.positions;
  const replay = useReplay(positions.length, (from, to) => {
    setSelected(null);
    setAccusing(false);
    setOverOpen(false);
    if (to === from + 1) play(cues2(positions[from], positions[to]), selfMoved(positions[from]));
    else play(['move']);
  });

  const chatting = snap.kind === 'online';
  const [chatOpen, setChatOpen] = useState(false);
  const unread = snap.unread;
  const lastUnread = useRef(unread);
  // Open chat: everything is read. Closed: show a short preview of what came in.
  useEffect(() => {
    const isNew = unread > lastUnread.current;
    lastUnread.current = unread;
    if (!unread) return;
    if (chatOpen) return session.readChat?.();
    if (!isNew) return;
    const msg = session.getSnap().chat.filter((m) => !m.mine).at(-1);
    if (!msg) return;
    const t: Toast = { id: ++toastId, kind: 'chat', text: `${session.getSnap().oppName ?? 'Opponent'}: ${msg.text}` };
    setToasts((all) => [...all.filter((x) => x.kind !== 'chat'), t].slice(-3));
    setTimeout(() => setToasts((all) => all.filter((x) => x.id !== t.id)), 3500);
  }, [unread, chatOpen, session]);
  const openChat = () => {
    setChatOpen(true);
    setToasts((all) => all.filter((x) => x.kind !== 'chat'));
  };

  const resultsOpen = over && overOpen && !dialog && !snap.privateMsg;
  const voiceBar = session.voice && <VoiceBar voice={session.voice} name={snap.oppName ?? 'Opponent'} />;

  const live = replay.live;
  const shown = live ? state : positions[replay.index];
  const canPlay = myTurn && live;
  const rows = useMemo(() => rows2(state.log, positions), [state.log, positions]);
  const moveNo = moveNumberAt(rows, replay.index);

  // New turn: clear selections; in same-screen games, hide the previous player's secrets.
  useEffect(() => {
    if (lastTurn.current !== turn) {
      lastTurn.current = turn;
      setSelected(null);
      setAccusing(false);
      setPromo(null);
      if (local) setShowSecrets(false);
    }
  }, [turn, local]);

  // Turn engine events into toasts and board effects.
  useEffect(() => {
    if (!state.events.length) return;
    const fresh = state.events
      .filter((e) => e.kind !== 'check')
      .map((e) => ({ id: ++toastId, kind: e.kind, text: e.text }));
    if (fresh.length) {
      setToasts((t) => [...t, ...fresh].slice(-3));
      fresh.forEach((t) => setTimeout(() => setToasts((all) => all.filter((x) => x.id !== t.id)), 3200));
    }
    const fx: BoardEffect[] = [];
    state.events.forEach((e, i) => {
      if (e.sq === undefined) return;
      const kind =
        e.kind === 'mine' ? 'boom' : e.kind === 'reveal' ? 'reveal' : e.kind === 'agent' || e.kind === 'defect' ? 'pulse' : null;
      if (kind) fx.push({ key: `${state.eventSeq}-${i}`, sq: e.sq, kind });
    });
    if (fx.length) {
      setEffects(fx);
      const t = setTimeout(() => setEffects([]), 1000);
      return () => clearTimeout(t);
    }
  }, [state.eventSeq, state.events]);

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelected(null);
        setAccusing(false);
      }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);

  useEffect(() => {
    if (over) setOverOpen(true);
  }, [over]);

  // Someone studying the final board should still see the invitation.
  useEffect(() => {
    if (snap.rematch === 'received') setOverOpen(true);
  }, [snap.rematch]);

  /* ---------------- derived board decorations ---------------- */

  const moves = useMemo(
    () => (selected !== null && canPlay ? legalMoves(state, selected) : []),
    [state, selected, canPlay],
  );

  const targets = useMemo(() => {
    const m = new Map<number, TargetKind>();
    for (const mv of moves) {
      // A secret queen's queen moves can be played but are never marked, so the
      // board does not give the piece away to anyone looking at the screen.
      if (mv.secret) continue;
      m.set(mv.to, state.board[mv.to] || mv.flag === 'ep' ? 'capture' : 'move');
    }
    return m;
  }, [moves, state.board]);

  const accusable = useMemo(() => (accusing ? accusablePieces(state) : []), [accusing, state]);
  const check = !over && inCheck(state);
  const shownCheck = !shown.result && inCheck(shown);
  const warning = !shown.result && collapseWarning(shown);

  const marks = useMemo(() => {
    const m = new Map<number, string[]>();
    const add = (sq: number, c: string) => m.set(sq, [...(m.get(sq) ?? []), c]);
    if (shown.lastMove) {
      add(shown.lastMove.from, 'last');
      add(shown.lastMove.to, 'last');
    }
    if (warning) for (let sq = 0; sq < 64; sq++) if (isEdge(shown, sq)) add(sq, 'doomed');
    if (shownCheck) add(kingSquare(shown.board, shown.turn), 'check');
    accusable.forEach((sq) => add(sq, 'eligible'));
    return m;
  }, [shown, warning, shownCheck, accusable]);

  const revealFor: Color[] = over ? ['w', 'b'] : showSecrets ? [me] : [];
  const revealKey = revealFor.join();

  const badges = useMemo(() => {
    const b = new Map<number, Badge[]>();
    const add = (sq: number, x: Badge) => b.set(sq, [...(b.get(sq) ?? []), x]);
    for (const c of revealKey ? (revealKey.split(',') as Color[]) : []) {
      const suffix = over && c === 'b' ? '-b' : '';
      shown.board.forEach((p, sq) => {
        if (!p) return;
        if (p.color === c && p.secretQueen && !p.revealed) add(sq, `crown${suffix}` as Badge);
        const a = shown.agents[c];
        if (a.targetId === p.id && a.status !== 'active') add(sq, `agent${suffix}` as Badge);
        const acc = shown.accused[c];
        if (!over && acc && acc.pieceId === p.id) add(sq, acc.correct ? 'caught' : 'cleared');
      });
    }
    return b;
  }, [shown, revealKey, over]);

  const visibleMines = useMemo(
    () => shown.mines.filter((m) => revealKey.includes(m.owner)),
    [shown.mines, revealKey],
  );

  /* ---------------- interactions ---------------- */

  const onSquare = useCallback(
    (sq: number) => {
      if (!canPlay) return;
      if (accusing) {
        if (accusable.includes(sq)) setDialog({ kind: 'accuse', sq });
        return;
      }
      const p = state.board[sq];
      if (selected !== null) {
        const mv = moves.find((m) => m.to === sq);
        if (mv) {
          if (mv.flag === 'promo') setPromo(mv);
          else {
            session.dispatch({ t: 'move', move: mv });
            setSelected(null);
          }
          return;
        }
      }
      if (p && p.color === me) setSelected(sq === selected ? null : sq);
      else setSelected(null);
    },
    [canPlay, accusing, accusable, state, selected, moves, me, session],
  );

  /* ---------------- panel data ---------------- */

  const avail = agentAvailability(state, me);
  const collapseIn = pliesToCollapse(shown);
  const size = shown.hi - shown.lo + 1;
  const period = settings.shrinkEvery * 2;
  const collapseProgress = collapseIn === null ? 1 : 1 - collapseIn / period;
  const collapseMoves = collapseIn === null ? null : Math.ceil(collapseIn / 2);
  const mySecrets = secretSummary(shown, me);
  const oppLabel = snap.kind === 'ai' ? `Computer (${LEVEL_LABEL[snap.level!]})` : snap.oppName ?? 'Opponent';

  // When a host leaves, the guest never learns what the host was hiding.
  const secretsUnknown = snap.role === 'guest' && state.result?.reason === OPPONENT_LEFT;

  let turnTitle: string;
  let turnSub: string;
  if (over) {
    turnTitle = resultTitle(state, snap.me);
    turnSub = state.result!.reason;
  } else if (local) {
    turnTitle = `${colorName(turn)} to move`;
    turnSub = check ? 'Your king is in check' : accusing ? 'Choose a pawn to interrogate' : 'Select a piece to move';
  } else if (turn === me) {
    turnTitle = 'Your move';
    turnSub = check ? 'Your king is in check!' : accusing ? 'Choose a pawn to interrogate' : `You play ${colorName(me)}`;
  } else {
    turnTitle = snap.thinking ? 'Computer is thinking…' : `${oppLabel} to move`;
    turnSub = `You play ${colorName(me)}`;
  }

  return (
    <div className="layout">
      <div className="board-wrap">
        <div className="toasts" aria-live="polite">
          {snap.kind === 'online' && !snap.oppConnected && !over && (
            <div className="toast toast-mine">Your opponent disconnected</div>
          )}
          {toasts.map((t) => (
            <div key={t.id} className={`toast toast-${t.kind}`}>
              {t.text}
            </div>
          ))}
        </div>
        <Board
          board={shown.board}
          lo={shown.lo}
          hi={shown.hi}
          flipped={flipped}
          selected={selected}
          targets={targets}
          marks={marks}
          badges={badges}
          mines={visibleMines}
          effects={live ? effects : NO_EFFECTS}
          dimPieces={accusing}
          onSquare={onSquare}
        />
      </div>

      <aside className="panel">
        <div className="panel-head">
          <button className="btn" onClick={() => (over ? onMenu() : setDialog({ kind: 'menu' }))}>
            <HomeIcon size={17} /> Home
          </button>
          <span className="muted small">
            {snap.kind === 'online' && !snap.matched ? `Room ${snap.code} · ` : snap.kind !== 'local' ? `vs ${oppLabel} · ` : ''}Move {fullMove(state)}
          </span>
          {session.voice && <CallButton voice={session.voice} disabled={!snap.oppConnected} />}
        </div>

        {!resultsOpen && voiceBar}

        <div className={`panel-body${chatOpen ? ' chat-open' : ''}`}>
          <div className={`card turn-card${!over && !local && turn === me ? ' my-turn' : ''}`}>
            <span className={`turn-dot dot-${turn}${snap.thinking ? ' pulse' : ''}`} />
            <div className="grow">
              <div className="turn-title">{turnTitle}</div>
              <div className="muted small">{turnSub}</div>
            </div>
            {check && <span className="pill danger">Check</span>}
          </div>

          {chatOpen && (
            <Chat
              messages={snap.chat}
              title={`Chat with ${snap.oppName ?? 'your opponent'}`}
              mutedNote={`You won’t get messages or calls from ${snap.oppName ?? 'your opponent'}.`}
              offline={snap.oppConnected ? null : `${snap.oppName ?? 'Your opponent'} is no longer connected.`}
              muted={snap.chatMuted}
              onSend={(text) => session.sendChat?.(text) ?? false}
              onMute={(m) => session.muteChat?.(m)}
              onClose={() => setChatOpen(false)}
            />
          )}

          {settings.shrink && (
            <div className={`card collapse-card${warning ? ' warn' : ''}`}>
              <div className="row between">
                <span className="label">
                  <CollapseIcon size={16} /> Board {size}×{size}
                </span>
                <span className={`small ${warning ? 'warn-text' : 'muted'}`}>
                  {over
                    ? ''
                    : collapseMoves === null
                      ? 'Final size'
                      : warning
                        ? `Collapsing in ${collapseMoves} move${collapseMoves > 1 ? 's' : ''}!`
                        : `Collapses in ${collapseMoves} moves`}
                </span>
              </div>
              <div className="bar">
                <span style={{ width: `${collapseProgress * 100}%` }} />
              </div>
            </div>
          )}

          {!over && anySecrets && (
            <div className="card secrets-card">
              <button
                className={`btn secret-toggle${showSecrets ? ' on' : ''}`}
                onClick={() => {
                  setShowSecrets((v) => !v);
                  setSelected(null);
                }}
              >
                {showSecrets ? <EyeOffIcon size={17} /> : <EyeIcon size={17} />}
                {showSecrets ? 'Hide my secrets' : 'Show my secrets'}
              </button>
              {showSecrets ? (
                <ul className="secret-list">
                  {mySecrets.map((s) => (
                    <li key={s.label}>
                      <s.icon size={15} />
                      <span className="muted">{s.label}</span>
                      <span className="grow right">{s.value}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted small hint">
                  {local ? `Make sure only ${colorName(turn)} is looking.` : 'Your secrets are hidden.'}
                </p>
              )}

              {(settings.sleeperAgent || settings.spyHunt) && (
                <div className="action-row">
                  {settings.sleeperAgent && (
                    <button
                      className="btn action"
                      disabled={!canPlay || avail !== 'ready' || accusing}
                      onClick={() => setDialog({ kind: 'agent' })}
                    >
                      {avail === 'locked' ? <LockIcon size={16} /> : <AgentIcon size={16} />}
                      <span className="action-text">
                        <span>Wake agent</span>
                        <span className="small muted">
                          {avail === 'locked'
                            ? `From move ${AGENT_UNLOCK_MOVE}`
                            : avail === 'used'
                              ? state.agents[me].status === 'active'
                                ? 'Already active'
                                : 'Caught by spy hunt'
                              : 'Uses your turn'}
                        </span>
                      </span>
                    </button>
                  )}
                  {settings.spyHunt && (
                    <button
                      className={`btn action${accusing ? ' on' : ''}`}
                      disabled={!canPlay || (!accusing && !canAccuse(state, me))}
                      onClick={() => {
                        setAccusing((v) => !v);
                        setSelected(null);
                      }}
                    >
                      <SearchIcon size={16} />
                      <span className="action-text">
                        <span>{accusing ? 'Cancel hunt' : 'Spy hunt'}</span>
                        <span className="small muted">
                          {state.accused[me] ? 'Used' : check ? 'Not while in check' : '1 use · your turn'}
                        </span>
                      </span>
                    </button>
                  )}
                </div>
              )}
              {snap.notice && <p className="notice small">{snap.notice}</p>}
            </div>
          )}

          <div className="card captures">
            {(['w', 'b'] as Color[]).map((c) => (
              <div className="capture-row" key={c}>
                <span className={`turn-dot dot-${c} sm`} />
                <div className="capture-glyphs">
                  {shown.captured[c].length === 0 && <span className="muted small">No captures</span>}
                  {shown.captured[c].map((p, i) => (
                    <PieceGlyph key={i} kind={p.kind} color={p.color} className="mini" />
                  ))}
                </div>
              </div>
            ))}
            {shown.voided.length > 0 && (
              <div className="capture-row">
                <CollapseIcon size={14} className="muted" />
                <div className="capture-glyphs">
                  {shown.voided.map((p, i) => (
                    <PieceGlyph key={i} kind={p.kind} color={p.color} className="mini" />
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="card log-card">
            <MoveTable rows={rows} colors={COLORS} replay={replay} />
          </div>
        </div>

        <ReplayBar replay={replay} moveNo={moveNo} backLabel={over ? 'Final position' : !local && myTurn ? 'Back to your move' : 'Back to game'} />

        <div className="toolbar">
          <button className="icon-btn" title="Flip board" onClick={() => setFlipped((f) => !f)}>
            <FlipIcon />
          </button>
          <button className="icon-btn" title="How to play" onClick={() => setDialog({ kind: 'help' })}>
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
          {chatting && (
            <button
              className={`icon-btn chat-btn${chatOpen ? ' on' : ''}`}
              title={chatOpen ? 'Close chat' : 'Chat'}
              aria-label={unread ? `Chat, ${unread} unread` : 'Chat'}
              aria-expanded={chatOpen}
              onClick={() => (chatOpen ? setChatOpen(false) : openChat())}
            >
              <ChatIcon />
              {unread > 0 && !chatOpen && <span className="unread">{unread > 9 ? '9+' : unread}</span>}
            </button>
          )}
          <div className="grow" />
          {!over ? (
            <>
              {snap.kind !== 'ai' && (
                <button
                  className="icon-btn"
                  title="Offer draw"
                  disabled={snap.drawOffer === 'sent'}
                  onClick={() => setDialog({ kind: 'draw' })}
                >
                  ½
                </button>
              )}
              <button className="btn" onClick={() => setDialog({ kind: 'resign' })}>
                <FlagIcon size={16} /> Resign
              </button>
            </>
          ) : (
            <button className="btn primary small" onClick={() => setOverOpen(true)}>
              Results
            </button>
          )}
        </div>
        {snap.drawOffer === 'sent' && !over && <p className="muted small center">Draw offered — waiting for an answer…</p>}
      </aside>

      {/* ---------------- dialogs ---------------- */}

      {promo && (
        <Modal onClose={() => setPromo(null)}>
          <h3>Promote pawn</h3>
          <div className="promo-grid">
            {(['Q', 'R', 'B', 'N'] as PromoKind[]).map((k) => (
              <button
                key={k}
                className="promo-btn"
                onClick={() => {
                  session.dispatch({ t: 'move', move: promo, promo: k });
                  setPromo(null);
                  setSelected(null);
                }}
              >
                <PieceGlyph kind={k} color={me} />
              </button>
            ))}
          </div>
        </Modal>
      )}

      {dialog?.kind === 'agent' && (
        <Modal onClose={() => setDialog(null)} tone="secret">
          <h3>Wake your sleeper agent?</h3>
          <p className="muted">Your agent switches to your side right now. This uses your turn.</p>
          <div className="modal-actions">
            <button className="btn ghost" onClick={() => setDialog(null)}>Cancel</button>
            <button className="btn primary" onClick={() => { setDialog(null); session.dispatch({ t: 'agent' }); }}>
              Wake agent
            </button>
          </div>
        </Modal>
      )}

      {dialog?.kind === 'accuse' && (
        <Modal onClose={() => setDialog(null)} tone="secret">
          <h3>Accuse the pawn on {sqName(dialog.sq)}?</h3>
          <p className="muted">This uses your turn and your only spy hunt. Only you will see the result.</p>
          <div className="modal-actions">
            <button className="btn ghost" onClick={() => setDialog(null)}>Cancel</button>
            <button
              className="btn primary"
              onClick={() => {
                const sq = dialog.sq;
                setDialog(null);
                setAccusing(false);
                session.dispatch({ t: 'accuse', sq });
              }}
            >
              Accuse
            </button>
          </div>
        </Modal>
      )}

      {snap.privateMsg && (
        <Modal onClose={() => session.clearPrivate()} tone={snap.privateMsg.tone}>
          <span className="eyebrow">Private — for your eyes only</span>
          <h3>{snap.privateMsg.title}</h3>
          <p className="muted">{snap.privateMsg.body}</p>
          <div className="modal-actions">
            <button className="btn primary" onClick={() => session.clearPrivate()}>
              {local && !over ? `Got it — pass to ${colorName(turn)}` : 'Got it'}
            </button>
          </div>
        </Modal>
      )}

      {dialog?.kind === 'resign' && (
        <Modal onClose={() => setDialog(null)} tone="danger">
          <h3>Resign{local ? ` as ${colorName(turn)}` : ''}?</h3>
          <p className="muted">{local ? colorName(other(turn)) : oppLabel} wins the game.</p>
          <div className="modal-actions">
            <button className="btn ghost" onClick={() => setDialog(null)}>Cancel</button>
            <button className="btn danger" onClick={() => { setDialog(null); session.dispatch({ t: 'resign' }); }}>
              Resign
            </button>
          </div>
        </Modal>
      )}

      {dialog?.kind === 'draw' && (
        <Modal onClose={() => setDialog(null)}>
          <h3>{local ? 'Agree to a draw?' : 'Offer a draw?'}</h3>
          <p className="muted">
            {local ? 'Both players must agree. The game ends immediately.' : `${oppLabel} can accept or decline.`}
          </p>
          <div className="modal-actions">
            <button className="btn ghost" onClick={() => setDialog(null)}>Keep playing</button>
            <button className="btn primary" onClick={() => { setDialog(null); session.offerDraw(); }}>
              {local ? 'Both agree' : 'Offer draw'}
            </button>
          </div>
        </Modal>
      )}

      {snap.drawOffer === 'received' && !over && (
        <Modal>
          <h3>{oppLabel} offers a draw</h3>
          <p className="muted">Accept to end the game as a draw.</p>
          <div className="modal-actions">
            <button className="btn ghost" onClick={() => session.answerDraw(false)}>Decline</button>
            <button className="btn primary" onClick={() => session.answerDraw(true)}>Accept draw</button>
          </div>
        </Modal>
      )}

      {dialog?.kind === 'menu' && (
        <Modal onClose={() => setDialog(null)}>
          <h3>Leave this game?</h3>
          <p className="muted">
            {snap.kind === 'online' ? (snap.matched && !over ? 'Leaving now counts as a loss.' : 'You will leave the room and the game will end.') : 'The current game will be lost.'}
          </p>
          <div className="modal-actions">
            <button className="btn ghost" onClick={() => setDialog(null)}>Stay</button>
            <button className="btn danger" onClick={onMenu}>Leave</button>
          </div>
        </Modal>
      )}

      {dialog?.kind === 'help' && <HowToPlay onClose={() => setDialog(null)} />}

      {resultsOpen && (
        <Modal onClose={() => setOverOpen(false)} wide>
          <span className="eyebrow results">Game over · move {fullMove(state)}</span>
          <h2 className="result-title">{resultTitle(state, snap.me)}</h2>
          <p className="muted">{state.result!.reason}</p>
          {anySecrets && (
            <div className="reveal-grid">
              {(['w', 'b'] as Color[]).filter((c) => c === me || !secretsUnknown).map((c) => (
                <div className="reveal-col" key={c}>
                  <div className="reveal-head">
                    <span className={`turn-dot dot-${c} sm`} /> {colorName(c)}'s secrets
                  </div>
                  <ul className="secret-list">
                    {secretSummary(state, c, true).map((s) => (
                      <li key={s.label}>
                        <s.icon size={15} />
                        <span className="muted">{s.label}</span>
                        <span className="grow right">{s.value}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          )}
          {snap.kind === 'online' && (!snap.oppConnected || snap.rematch !== 'none') && (
            <p className="muted center" role="status">
              {!snap.oppConnected
                ? `${oppLabel} left the room.`
                : snap.rematch === 'sent'
                  ? `Rematch offered. Waiting for ${oppLabel}…`
                  : `${oppLabel} wants a rematch!`}
            </p>
          )}
          {voiceBar}
          <div className="modal-actions">
            <button className="btn ghost" onClick={() => setOverOpen(false)}>Review game</button>
            {chatting && (
              <button className="btn ghost" onClick={() => { setOverOpen(false); openChat(); }}>
                Chat{unread ? ` (${unread})` : ''}
              </button>
            )}
            <button className="btn ghost" onClick={onMenu}>Main menu</button>
            {snap.matched && (
              <button className={`btn${snap.oppConnected ? '' : ' primary'}`} onClick={onNewOpponent}>New opponent</button>
            )}
            <button
              className={`btn${snap.matched && !snap.oppConnected ? '' : ' primary'}`}
              disabled={snap.kind === 'online' && (!snap.oppConnected || snap.rematch === 'sent')}
              onClick={() => (onRematch ? onRematch() : session.requestRematch?.())}
            >
              {snap.rematch === 'received' ? 'Accept rematch' : 'Rematch'}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function resultTitle(s: GameState, me: Color | null) {
  if (!s.result) return '';
  if (!s.result.winner) return 'Draw';
  if (me) return s.result.winner === me ? 'You win!' : 'You lost';
  return `${colorName(s.result.winner)} wins`;
}

/** One player's secrets, as far as the viewer is allowed to know them. */
function secretSummary(s: GameState, c: Color, final = false) {
  const out: { icon: typeof CrownIcon; label: string; value: string }[] = [];
  const findSq = (id: string | null) => s.board.findIndex((p) => p?.id === id);
  const sqId = s.secretQueenIds[c];

  if (s.settings.secretQueen && sqId) {
    const sq = findSq(sqId);
    const p = sq >= 0 ? s.board[sq]! : null;
    let value: string;
    if (!p || p.color !== c) value = 'Lost';
    else if (p.revealed) value = `Revealed on ${sqName(sq)}`;
    else if (!p.secretQueen) value = 'Lost';
    else value = `Hidden on ${sqName(sq)}`;
    out.push({ icon: CrownIcon, label: 'Secret queen', value: final ? `${describeId(sqId)} · ${value}` : value });
  }

  const a = s.agents[c];
  if (s.settings.sleeperAgent && a.targetId) {
    const sq = findSq(a.targetId);
    let value: string;
    if (a.status === 'active') value = sq >= 0 ? `Active on ${sqName(sq)}` : 'Activated, since lost';
    else if ((final || a.known) && a.status === 'busted') value = 'Caught by spy hunt';
    else if (sq < 0) value = 'Lost';
    else value = `Sleeping on ${sqName(sq)}`;
    out.push({ icon: AgentIcon, label: 'Sleeper agent', value });
  }

  if (s.settings.mines) {
    const live = s.mines.filter((m) => m.owner === c).map((m) => sqName(m.sq));
    out.push({ icon: MineIcon, label: 'Mines', value: live.length ? live.join(', ') : 'None left' });
  }

  if (s.settings.spyHunt && s.settings.sleeperAgent) {
    const acc = s.accused[c];
    const sq = acc ? findSq(acc.pieceId) : -1;
    out.push({
      icon: SearchIcon,
      label: 'Spy hunt',
      value: !acc ? 'Unused' : `${acc.correct ? 'Caught' : 'Cleared'} ${sq >= 0 ? sqName(sq) : 'a pawn'}`,
    });
  }
  return out;
}
