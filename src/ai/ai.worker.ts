/// <reference lib="webworker" />
import { chooseAction2, type Level } from './ai2';
import { chooseMove4 } from './ai4';
import type { GameState } from '../engine/types';
import type { State4 } from '../engine4/engine4';

export type AiRequest =
  | { id: number; kind: '2p'; state: GameState; level: Level }
  | { id: number; kind: '4p'; state: State4; level: Level };

self.onmessage = (e: MessageEvent<AiRequest>) => {
  const req = e.data;
  const result = req.kind === '2p' ? chooseAction2(req.state, req.level) : chooseMove4(req.state, req.level);
  (self as unknown as Worker).postMessage({ id: req.id, result });
};
