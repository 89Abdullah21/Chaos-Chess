import { describe, expect, it } from 'vitest';
import type { Cue } from './cues';
import { render } from './soundbank';

const CUES: Cue[] = ['start', 'move', 'capture', 'castle', 'promote', 'check', 'boom', 'collapse', 'special', 'out', 'end'];

describe('sound bank', () => {
  it.each(CUES)('%s is audible, never clips and ends in silence', (cue) => {
    const d = render(cue, 44100);
    const peak = d.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    expect(d.every(Number.isFinite)).toBe(true);
    expect(peak).toBeGreaterThan(0.2);
    expect(peak).toBeLessThanOrEqual(0.95);
    expect(Math.abs(d[d.length - 1])).toBeLessThan(0.001);
  });

  it('makes every take slightly different', () => {
    expect(render('move', 44100)).not.toEqual(render('move', 44100));
  });
});
