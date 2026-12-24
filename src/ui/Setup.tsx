import { useMemo, useState, type ReactNode } from 'react';
import { colorName, initialBoard, mineRanks, other, rankOf, sqName } from '../engine/engine';
import type { Color, Settings, SetupChoice } from '../engine/types';
import { Board, type Badge } from './Board';
import { describeId } from './describe';
import { AgentIcon, CrownIcon, EyeOffIcon, MineIcon, ShuffleIcon } from './icons';

type Step = 'queen' | 'agent' | 'mines';

const EMPTY: SetupChoice = { secretQueenId: null, agentTargetId: null, mines: [] };

export function Setup({
  settings,
  players = ['w', 'b'],
  handoff: useHandoff = true,
  onDone,
  onCancel,
  banner,
}: {
  settings: Settings;
  /** Who sets up on this screen, in order. */
  players?: Color[];
  /** Show "pass the device" screens between players (same-screen games). */
  handoff?: boolean;
  onDone: (setup: Record<Color, SetupChoice>) => void;
  onCancel: () => void;
  /** Shown above the instructions, such as a call in progress. */
  banner?: ReactNode;
}) {
  const board = useMemo(() => initialBoard(settings), [settings]);
  const steps = useMemo(() => {
    const s: Step[] = [];
    if (settings.secretQueen) s.push('queen');
    if (settings.sleeperAgent) s.push('agent');
    if (settings.mines) s.push('mines');
    return s;
  }, [settings]);

  const [playerIdx, setPlayerIdx] = useState(0);
  const color = players[playerIdx];
  const [handoff, setHandoff] = useState(useHandoff);
  const [stepIdx, setStepIdx] = useState(0);
  const [choices, setChoices] = useState<Record<Color, SetupChoice>>({ w: { ...EMPTY }, b: { ...EMPTY } });

  const step = steps[stepIdx];
  const mine = choices[color];
  const update = (patch: Partial<SetupChoice>) => setChoices((c) => ({ ...c, [color]: { ...c[color], ...patch } }));

  const eligible = useMemo(() => {
    const out: number[] = [];
    for (let sq = 0; sq < 64; sq++) {
      const p = board[sq];
      if (step === 'queen' && p && p.color === color && p.kind !== 'K' && p.kind !== 'Q') out.push(sq);
      if (step === 'agent' && p && p.color === other(color) && p.kind === 'P') out.push(sq);
      if (step === 'mines' && !p && mineRanks(color).includes(rankOf(sq))) out.push(sq);
    }
    return out;
  }, [board, step, color]);

  const queenSq = board.findIndex((p) => p?.id === mine.secretQueenId);
  const agentSq = board.findIndex((p) => p?.id === mine.agentTargetId);

  const stepDone =
    step === 'queen'
      ? !!mine.secretQueenId
      : step === 'agent'
        ? !!mine.agentTargetId
        : mine.mines.length === settings.minesPerPlayer;

  const onSquare = (sq: number) => {
    if (!eligible.includes(sq)) return;
    const p = board[sq];
    if (step === 'queen') update({ secretQueenId: mine.secretQueenId === p!.id ? null : p!.id });
    else if (step === 'agent') update({ agentTargetId: mine.agentTargetId === p!.id ? null : p!.id });
    else {
      if (mine.mines.includes(sq)) update({ mines: mine.mines.filter((x) => x !== sq) });
      else if (mine.mines.length < settings.minesPerPlayer) update({ mines: [...mine.mines, sq] });
      else update({ mines: [...mine.mines.slice(1), sq] });
    }
  };

  const randomize = () => {
    const pick = <T,>(a: T[]) => a[Math.floor(Math.random() * a.length)];
    if (step === 'queen') update({ secretQueenId: board[pick(eligible)]!.id });
    else if (step === 'agent') update({ agentTargetId: board[pick(eligible)]!.id });
    else {
      const pool = [...eligible];
      const picked: number[] = [];
      while (picked.length < settings.minesPerPlayer && pool.length) {
        picked.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
      }
      update({ mines: picked });
    }
  };

  const next = () => {
    if (stepIdx < steps.length - 1) return setStepIdx(stepIdx + 1);
    if (playerIdx < players.length - 1) {
      setPlayerIdx(playerIdx + 1);
      setStepIdx(0);
      setHandoff(useHandoff);
    } else {
      onDone(choices);
    }
  };
  const lastPlayer = playerIdx === players.length - 1;

  if (handoff) {
    return (
      <div className="handoff">
        <div className="handoff-card">
          <div className="handoff-icon">
            <EyeOffIcon size={28} />
          </div>
          <span className="eyebrow">Secret setup · {playerIdx + 1} of {players.length}</span>
          <h2>Pass the device to {colorName(color)}</h2>
          <p className="muted">
            {colorName(other(color))}, look away. {colorName(color)} is about to choose their secrets.
          </p>
          <div className="handoff-actions">
            <button className="btn primary big" onClick={() => setHandoff(false)}>
              I'm {colorName(color)} — continue
            </button>
            {playerIdx === 0 && (
              <button className="btn ghost" onClick={onCancel}>
                Back to menu
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  const marks = new Map<number, string[]>();
  eligible.forEach((sq) => marks.set(sq, ['eligible']));
  const badges = new Map<number, Badge[]>();
  if (queenSq >= 0) {
    badges.set(queenSq, ['crown']);
    marks.set(queenSq, ['picked']);
  }
  if (agentSq >= 0) {
    badges.set(agentSq, ['agent']);
    marks.set(agentSq, ['picked']);
  }
  mine.mines.forEach((sq) => marks.set(sq, ['picked']));

  const info: Record<Step, { icon: typeof CrownIcon; title: string; body: string; chosen: string }> = {
    queen: {
      icon: CrownIcon,
      title: 'Crown your secret queen',
      body: 'Choose one of your pieces (not the king or queen). It keeps its normal moves and can secretly move like a queen.',
      chosen: mine.secretQueenId ? describeId(mine.secretQueenId) : 'Nothing chosen yet',
    },
    agent: {
      icon: AgentIcon,
      title: 'Plant your sleeper agent',
      body: 'Choose one enemy pawn. From move 10 you can wake it and it joins your side — unless they hunt it down first.',
      chosen: mine.agentTargetId ? describeId(mine.agentTargetId) : 'Nothing chosen yet',
    },
    mines: {
      icon: MineIcon,
      title: `Hide ${settings.minesPerPlayer} mines`,
      body: 'Place them on the highlighted squares. Enemy pieces that stop on a mine are destroyed. Kings disarm them.',
      chosen: mine.mines.length ? mine.mines.map(sqName).join(', ') : 'No mines placed yet',
    },
  };
  const cur = info[step];

  return (
    <div className="layout">
      <div className="board-wrap">
        <Board
          board={board}
          lo={0}
          hi={7}
          flipped={color === 'b'}
          marks={marks}
          badges={badges}
          mines={settings.mines ? mine.mines.map((sq) => ({ sq, owner: color })) : []}
          onSquare={onSquare}
        />
      </div>
      <aside className="panel">
        <div className="panel-head">
          <button className="btn" onClick={() => (stepIdx > 0 ? setStepIdx(stepIdx - 1) : onCancel())}>
            {stepIdx > 0 ? '← Back' : '← Leave'}
          </button>
          <span className="eyebrow">Secret setup — {colorName(color)}</span>
          <div className="stepper">
            {steps.map((s, i) => (
              <span key={s} className={`dot${i === stepIdx ? ' active' : ''}${i < stepIdx ? ' done' : ''}`} />
            ))}
          </div>
        </div>

        {banner}

        <div className="panel-body">
          <div className="card step-card">
            <div className="step-icon">
              <cur.icon size={22} />
            </div>
            <h3>{cur.title}</h3>
            <p className="muted">{cur.body}</p>
            <div className={`chosen${stepDone ? ' ok' : ''}`}>{cur.chosen}</div>
            <button className="btn ghost small" onClick={randomize}>
              <ShuffleIcon size={15} /> Pick for me
            </button>
          </div>

        </div>

        <div className="panel-actions">
          <button className="btn primary big wide" onClick={next} disabled={!stepDone}>
            {stepIdx < steps.length - 1 ? 'Next' : !lastPlayer ? 'Lock in & pass' : 'Lock in & start'}
          </button>
        </div>
      </aside>
    </div>
  );
}
