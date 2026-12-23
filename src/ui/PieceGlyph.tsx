import type { Color, Kind } from '../engine/types';
import { pieceUrl, set4, type PieceSet } from './pieceArt';

/**
 * A chess piece image. `color` is 'w' | 'b' for two-player sets;
 * pass `four` to treat 'r' | 'b' | 'y' | 'g' as the four-player colours.
 * Size follows the font-size (1em square).
 */
export function PieceGlyph({
  kind,
  color,
  four = false,
  className = '',
}: {
  kind: Kind;
  color: Color | 'r' | 'y' | 'g';
  four?: boolean;
  className?: string;
}) {
  const set: PieceSet = four ? set4[color as keyof typeof set4] : (color as 'w' | 'b');
  return <span className={`glyph ${className}`} style={{ backgroundImage: pieceUrl(set, kind) }} aria-hidden />;
}

export const pieceLabel = (color: Color, kind: Kind) =>
  `${color === 'w' ? 'White' : 'Black'} ${{ K: 'king', Q: 'queen', R: 'rook', B: 'bishop', N: 'knight', P: 'pawn' }[kind]}`;
