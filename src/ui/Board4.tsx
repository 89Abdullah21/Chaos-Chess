import { memo } from 'react';
import { N, file4, onBoard, rank4, type P4, type Piece4 } from '../engine4/engine4';
import { PieceGlyph } from './PieceGlyph';

export interface Board4Props {
  board: (Piece4 | null)[];
  /** Which colour sits at the bottom of the screen. */
  bottom: P4;
  selected: number | null;
  targets: Map<number, 'move' | 'capture'>;
  marks: Map<number, string[]>;
  onSquare: (sq: number) => void;
}

/** Map a square to its on-screen (row, col) for the chosen orientation. */
export function screenPos(sq: number, bottom: P4) {
  const r = rank4(sq);
  const f = file4(sq);
  const row = N - 1 - r;
  const col = f;
  switch (bottom) {
    case 'r':
      return { row, col };
    case 'y':
      return { row: N - 1 - row, col: N - 1 - col };
    case 'b':
      return { row: N - 1 - col, col: row };
    case 'g':
      return { row: col, col: N - 1 - row };
  }
}

function Board4Impl({ board, bottom, selected, targets, marks, onSquare }: Board4Props) {
  const squares = [];
  for (let sq = 0; sq < N * N; sq++) {
    const r = rank4(sq);
    const f = file4(sq);
    if (!onBoard(r, f)) continue;
    const { row, col } = screenPos(sq, bottom);
    const cls = ['sq4', (r + f) % 2 === 1 ? 'light' : 'dark'];
    if (selected === sq) cls.push('selected');
    const m = marks.get(sq);
    if (m) cls.push(...m);
    const t = targets.get(sq);
    squares.push(
      <div
        key={sq}
        className={cls.join(' ')}
        style={{ gridRow: row + 1, gridColumn: col + 1 }}
        onClick={() => onSquare(sq)}
      >
        {t && <span className={`target target-${t}`} />}
      </div>,
    );
  }

  const pieces = [];
  for (let sq = 0; sq < N * N; sq++) {
    const p = board[sq];
    if (!p) continue;
    const { row, col } = screenPos(sq, bottom);
    pieces.push(
      <div
        key={p.id}
        className={`piece4${selected === sq ? ' lifted' : ''}`}
        style={{ transform: `translate(${col * 100}%, ${row * 100}%)` }}
      >
        <PieceGlyph kind={p.kind} color={p.color} className={`p4 p4-${p.color}`} />
      </div>,
    );
  }

  return (
    <div className="board board4" role="grid">
      <div className="squares4">{squares}</div>
      <div className="layer pieces">{pieces}</div>
    </div>
  );
}

export const Board4 = memo(Board4Impl);
