import { pieceName, sqName, sqAt } from '../engine/engine';
import type { Kind } from '../engine/types';

/** Piece ids look like "wN6": colour, starting kind, starting file. */
export function startSquare(id: string): number {
  const color = id[0];
  const kind = id[1] as Kind;
  const f = Number(id.slice(2));
  const r = kind === 'P' ? (color === 'w' ? 1 : 6) : color === 'w' ? 0 : 7;
  return sqAt(r, f);
}

export function describeId(id: string): string {
  return `${pieceName(id[1] as Kind)} from ${sqName(startSquare(id))}`;
}
