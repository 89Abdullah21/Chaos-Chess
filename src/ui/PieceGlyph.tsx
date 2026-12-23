import type { Color, Kind } from '../engine/types';

// Filled glyphs for both sides; colour comes from CSS. U+FE0E forces text (not emoji) presentation.
const GLYPH: Record<Kind, string> = {
  K: '\u265A\uFE0E',
  Q: '\u265B\uFE0E',
  R: '\u265C\uFE0E',
  B: '\u265D\uFE0E',
  N: '\u265E\uFE0E',
  P: '\u265F\uFE0E',
};

export function PieceGlyph({ kind, color, className = '' }: { kind: Kind; color: Color | 'r' | 'y' | 'g'; className?: string }) {
  return (
    <span className={`glyph glyph-${color} ${className}`} aria-hidden>
      {GLYPH[kind]}
    </span>
  );
}

export const pieceLabel = (color: Color, kind: Kind) =>
  `${color === 'w' ? 'White' : 'Black'} ${{ K: 'king', Q: 'queen', R: 'rook', B: 'bishop', N: 'knight', P: 'pawn' }[kind]}`;
