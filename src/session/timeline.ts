import { Store } from './store';

export interface Position {
  ply: number;
  log: readonly unknown[];
}

/**
 * Adds a position to the list of everything that has happened in a game.
 * A shorter log or lower ply means a new game; the same ply and log means the
 * position only gained a result (a resignation or draw), so it is replaced.
 */
export function record<S extends Position>(list: S[], next: S | null): S[] {
  if (!next) return [];
  const last = list[list.length - 1];
  if (!last || next.ply < last.ply || next.log.length < last.log.length) return [next];
  if (next === last) return list;
  if (next.ply === last.ply && next.log.length === last.log.length) return [...list.slice(0, -1), next];
  return [...list, next];
}

/** A session store that remembers every position, so players can step back through the game. */
export class GameStore<S extends Position, T extends { state: S | null }> extends Store<T> {
  positions: S[] = [];

  protected override set(patch: Partial<T>) {
    if ('state' in patch) this.positions = record(this.positions, patch.state ?? null);
    super.set(patch);
  }
}
