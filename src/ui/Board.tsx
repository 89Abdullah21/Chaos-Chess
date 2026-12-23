import { memo } from 'react';
import { fileOf, rankOf } from '../engine/engine';
import type { Color, Piece } from '../engine/types';
import { AgentIcon, CheckIcon, CrownIcon, MineIcon, XIcon } from './icons';
import { PieceGlyph, pieceLabel } from './PieceGlyph';

export type TargetKind = 'move' | 'capture' | 'secret' | 'secret-capture';
export type Badge = 'crown' | 'crown-b' | 'agent' | 'agent-b' | 'cleared' | 'caught';

export interface BoardEffect {
  key: string | number;
  sq: number;
  kind: 'boom' | 'pulse' | 'reveal';
}

export interface BoardProps {
  board: (Piece | null)[];
  lo: number;
  hi: number;
  flipped?: boolean;
  selected?: number | null;
  targets?: Map<number, TargetKind>;
  /** Extra per-square classes, e.g. 'eligible', 'picked', 'last', 'check', 'doomed'. */
  marks?: Map<number, string[]>;
  badges?: Map<number, Badge[]>;
  mines?: { sq: number; owner: Color }[];
  effects?: BoardEffect[];
  dimPieces?: boolean;
  onSquare?: (sq: number) => void;
}

const FILES = 'abcdefgh';

function BoardImpl({
  board,
  lo,
  hi,
  flipped = false,
  selected = null,
  targets,
  marks,
  badges,
  mines = [],
  effects = [],
  dimPieces = false,
  onSquare,
}: BoardProps) {
  const pos = (sq: number) => {
    const r = rankOf(sq);
    const f = fileOf(sq);
    const col = flipped ? 7 - f : f;
    const row = flipped ? r : 7 - r;
    return { col, row };
  };
  const inB = (sq: number) => {
    const r = rankOf(sq);
    const f = fileOf(sq);
    return r >= lo && r <= hi && f >= lo && f <= hi;
  };

  const squares = [];
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const f = flipped ? 7 - col : col;
      const r = flipped ? row : 7 - row;
      const sq = r * 8 + f;
      const light = (r + f) % 2 === 1;
      const active = inB(sq);
      const cls = ['sq', light ? 'light' : 'dark'];
      if (!active) cls.push('void');
      if (selected === sq) cls.push('selected');
      const m = marks?.get(sq);
      if (m) cls.push(...m);
      const t = targets?.get(sq);
      const showFile = active && r === (flipped ? hi : lo);
      const showRank = active && f === (flipped ? hi : lo);
      squares.push(
        <div
          key={sq}
          className={cls.join(' ')}
          onClick={active && onSquare ? () => onSquare(sq) : undefined}
          role="gridcell"
          aria-label={`${FILES[f]}${r + 1}`}
        >
          {showRank && <span className="coord coord-rank">{r + 1}</span>}
          {showFile && <span className="coord coord-file">{FILES[f]}</span>}
          {t && <span className={`target target-${t}`} />}
        </div>,
      );
    }
  }

  const pieces = [];
  for (let sq = 0; sq < 64; sq++) {
    const p = board[sq];
    if (!p) continue;
    const { col, row } = pos(sq);
    const b = badges?.get(sq);
    pieces.push(
      <div
        key={p.id}
        className={`piece${selected === sq ? ' lifted' : ''}${dimPieces ? ' dim' : ''}`}
        style={{ transform: `translate(${col * 100}%, ${row * 100}%)` }}
        aria-label={pieceLabel(p.color, p.kind)}
      >
        <PieceGlyph kind={p.kind} color={p.color} />
        {b?.map((x) => (
          <span key={x} className={`badge badge-${x}`}>
            {x.startsWith('crown') && <CrownIcon size={12} strokeWidth={2.4} />}
            {x.startsWith('agent') && <AgentIcon size={12} strokeWidth={2.4} />}
            {x === 'cleared' && <CheckIcon size={12} strokeWidth={3} />}
            {x === 'caught' && <XIcon size={12} strokeWidth={3} />}
          </span>
        ))}
      </div>,
    );
  }

  return (
    <div className="board" role="grid">
      <div className="squares">{squares}</div>
      <div className="layer">
        {mines.map((m) => {
          const { col, row } = pos(m.sq);
          return (
            <div
              key={`mine-${m.sq}`}
              className={`mine mine-${m.owner}${board[m.sq] ? ' under' : ''}`}
              style={{ transform: `translate(${col * 100}%, ${row * 100}%)` }}
            >
              <MineIcon />
            </div>
          );
        })}
      </div>
      <div className="layer pieces">{pieces}</div>
      <div className="layer">
        {effects.map((e) => {
          const { col, row } = pos(e.sq);
          return (
            <div
              key={e.key}
              className={`fx fx-${e.kind}`}
              style={{ transform: `translate(${col * 100}%, ${row * 100}%)` }}
            />
          );
        })}
      </div>
    </div>
  );
}

export const Board = memo(BoardImpl);
