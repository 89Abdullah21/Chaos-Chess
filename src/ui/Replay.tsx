import { useCallback, useEffect, useRef, useState } from 'react';
import type { Row } from './moveRows';

export interface Replay {
  /** Position being shown. */
  index: number;
  last: number;
  /** Showing the current position, where moves can be played. */
  live: boolean;
  go: (index: number) => void;
}

/**
 * Lets the viewer step through a game's positions with the arrow keys, the
 * step buttons or the move table. `onStep` runs after every jump.
 */
export function useReplay(count: number, onStep: (from: number, to: number) => void): Replay {
  const last = Math.max(0, count - 1);
  // null follows the game; a number stays on that position while the game goes on.
  const [at, setAt] = useState<number | null>(null);
  const index = at === null || at >= last ? last : at;
  const now = useRef({ index, last, onStep });
  now.current = { index, last, onStep };

  const go = useCallback((to: number) => {
    const cur = now.current;
    const next = Math.max(0, Math.min(cur.last, to));
    if (next === cur.index) return;
    setAt(next === cur.last ? null : next);
    const from = cur.index;
    cur.index = next;
    cur.onStep(from, next);
  }, []);

  // A rematch starts a new, shorter list: follow it from the beginning.
  const seen = useRef(count);
  useEffect(() => {
    if (count < seen.current) setAt(null);
    seen.current = count;
  }, [count]);

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
      if (e.target instanceof HTMLElement && e.target.closest('input, textarea, select')) return;
      // Arrow keys belong to an open dialog, except the results, which make way for the replay.
      if (document.querySelector('.overlay:not(:has(.results))')) return;
      const { index: i, last: end } = now.current;
      const to = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: end }[e.key];
      if (to === undefined) return;
      e.preventDefault();
      go(to);
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [go]);

  return { index, last, live: index === last, go };
}

export function MoveTable({ rows, colors, replay }: { rows: Row[]; colors: string[]; replay: Replay }) {
  const box = useRef<HTMLDivElement>(null);
  const { index, last, go } = replay;

  // Keep the shown move in view, scrolling only the table itself.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const cur = el.querySelector<HTMLElement>('[aria-current]');
    if (index === last) el.scrollTop = el.scrollHeight;
    else if (!cur) el.scrollTop = 0;
    else {
      const b = el.getBoundingClientRect();
      const c = cur.getBoundingClientRect();
      if (c.top < b.top + 8) el.scrollTop -= b.top + 8 - c.top;
      else if (c.bottom > b.bottom - 8) el.scrollTop += c.bottom - b.bottom + 8;
    }
  }, [index, last, rows.length]);

  // Several entries can share a position (a move and the mine it set off): mark the move.
  const marked = new Set<number>();
  const current = (step: number) => {
    if (step !== index || marked.has(step)) return undefined;
    marked.add(step);
    return 'step' as const;
  };

  return (
    <div className={`log moves-${colors.length}`} ref={box}>
      {rows.length === 0 && <span className="muted small">Moves will appear here.</span>}
      {rows.map((r, i) => (
        <div key={i} className="move-row">
          <button className="move-no" title={`Go to move ${r.no}`} onClick={() => go((r.cells.find(Boolean) ?? r.notes[0]).step)}>
            {r.no}.
          </button>
          {r.cells.map((c, k) =>
            c ? (
              <button key={k} className={`move-cell by-${colors[k]}`} aria-current={current(c.step)} title={c.text} onClick={() => go(c.step)}>
                {c.text}
              </button>
            ) : (
              <span key={k} />
            ),
          )}
          {r.notes.map((n, k) => (
            <button key={`n${k}`} className="move-note" aria-current={current(n.step)} onClick={() => go(n.step)}>
              {n.text}
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

export function ReplayBar({ replay, moveNo, backLabel }: { replay: Replay; moveNo: number; backLabel: string }) {
  const { index, last, live, go } = replay;
  const step = (label: string, glyph: string, to: number, off: boolean) => (
    <button className="icon-btn step-btn" title={label} aria-label={label} disabled={off} onClick={() => go(to)}>
      {glyph}
    </button>
  );
  return (
    <div className="replay-bar">
      {step('First position (Home)', '«', 0, index === 0)}
      {step('Previous move (←)', '‹', index - 1, index === 0)}
      {step('Next move (→)', '›', index + 1, live)}
      {step('Latest move (End)', '»', last, live)}
      <span className="muted small grow">{live ? (last > 0 ? 'Use ← → to review' : '') : moveNo ? `Move ${moveNo}` : 'Start'}</span>
      {!live && (
        <button className="btn primary small" onClick={() => go(last)}>
          {backLabel}
        </button>
      )}
    </div>
  );
}
