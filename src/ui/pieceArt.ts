/**
 * Piece artwork: the "cburnett" set by Colin M.L. Burnett (BSD / GPL / GFDL licensed),
 * the classic set used by Wikipedia and Lichess. See src/ui/pieces/CREDITS.md.
 * Four-player sets are the white pieces recoloured.
 */
import type { Kind } from '../engine/types';

const raw = import.meta.glob('./pieces/*.svg', { query: '?raw', import: 'default', eager: true }) as Record<
  string,
  string
>;

export type PieceSet = 'w' | 'b' | 'red' | 'blue' | 'yellow' | 'green';

const FILL: Record<Exclude<PieceSet, 'w' | 'b'>, string> = {
  red: '#e2574c',
  blue: '#4b8fe2',
  yellow: '#f1c232',
  green: '#4fb06d',
};

const cache = new Map<string, string>();

/** A CSS `url(...)` for the piece, ready for background-image. */
export function pieceUrl(set: PieceSet, kind: Kind): string {
  const key = set + kind;
  let url = cache.get(key);
  if (!url) {
    let svg = raw[`./pieces/${set === 'b' ? 'b' : 'w'}${kind}.svg`];
    if (set !== 'w' && set !== 'b') svg = svg.replaceAll('fill="#fff"', `fill="${FILL[set]}"`);
    url = `url("data:image/svg+xml;utf8,${encodeURIComponent(svg)}")`;
    cache.set(key, url);
  }
  return url;
}

export const set4 = { r: 'red', b: 'blue', y: 'yellow', g: 'green' } as const;
