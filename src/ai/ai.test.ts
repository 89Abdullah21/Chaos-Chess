import { describe, expect, it } from 'vitest';
import { reduce } from '../engine/actions';
import { DEFAULT_SETTINGS, createGame } from '../engine/engine';
import { createGame4, tryMove4 } from '../engine4/engine4';
import { aiSetup, chooseAction2 } from './ai2';
import { chooseMove4 } from './ai4';

describe('computer players', () => {
  it('plays a full chaos game against itself without illegal actions', () => {
    const settings = { ...DEFAULT_SETTINGS, shrinkEvery: 6 };
    let s = createGame(settings, { w: aiSetup(settings, 'w'), b: aiSetup(settings, 'b') });
    let plies = 0;
    while (!s.result && plies < 120) {
      const a = chooseAction2(s, plies % 2 ? 'medium' : 'easy');
      const out = reduce(s, s.turn, a);
      expect(out.notice).toBeUndefined();
      s = out.state;
      plies++;
    }
    expect(plies).toBeGreaterThan(5);
  }, 60000);

  it('advanced search answers within a few seconds', () => {
    const s = createGame(DEFAULT_SETTINGS, { w: aiSetup(DEFAULT_SETTINGS, 'w'), b: aiSetup(DEFAULT_SETTINGS, 'b') });
    const t = performance.now();
    const a = chooseAction2(s, 'hard');
    expect(performance.now() - t).toBeLessThan(4000);
    expect(reduce(s, 'w', a).notice).toBeUndefined();
  });

  it('plays four-player games to the end', () => {
    let s = createGame4();
    for (let i = 0; i < 400 && !s.result; i++) {
      const m = chooseMove4(s, 'hard');
      expect(m).not.toBeNull();
      const next = tryMove4(s, s.turn, m!.from, m!.to);
      expect(next).not.toBeNull();
      s = next!;
    }
    expect(s.ply).toBeGreaterThan(20);
  }, 60000);
});
