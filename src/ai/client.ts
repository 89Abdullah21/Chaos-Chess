import type { Action } from '../engine/actions';
import type { GameState } from '../engine/types';
import type { Move4, State4 } from '../engine4/engine4';
import type { Level } from './ai2';

/** Runs the computer players off the main thread so the board never stutters. */
let worker: Worker | null = null;
let seq = 0;
const pending = new Map<number, (r: unknown) => void>();

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL('./ai.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<{ id: number; result: unknown }>) => {
      pending.get(e.data.id)?.(e.data.result);
      pending.delete(e.data.id);
    };
  }
  return worker;
}

function ask<T>(msg: object): Promise<T> {
  const id = ++seq;
  return new Promise<T>((resolve) => {
    pending.set(id, resolve as (r: unknown) => void);
    getWorker().postMessage({ ...msg, id });
  });
}

export const think2 = (state: GameState, level: Level) => ask<Action>({ kind: '2p', state, level });
export const think4 = (state: State4, level: Level) => ask<Move4 | null>({ kind: '4p', state, level });

export const LEVEL_LABEL: Record<Level, string> = { easy: 'Beginner', medium: 'Intermediate', hard: 'Advanced' };
export type { Level };
