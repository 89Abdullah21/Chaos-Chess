import type { LogEntry } from '../engine/types';
import { ORDER, type State4 } from '../engine4/engine4';

export interface Cell {
  text: string;
  /** The position (index into the session's positions) right after this move. */
  step: number;
}
export interface Note extends Cell {
  color: string;
}
export interface Row {
  no: number;
  cells: (Cell | null)[];
  /** Things that happened besides the moves: mines, collapses, knockouts. */
  notes: Note[];
}

/** For each log entry, the first position that contains it. */
function stepsOf(entries: number, positions: { log: readonly unknown[] }[]): number[] {
  const out: number[] = [];
  let step = 0;
  for (let i = 0; i < entries; i++) {
    while (step < positions.length - 1 && positions[step].log.length <= i) step++;
    out.push(step);
  }
  return out;
}

/** Secret actions use up a turn, so they sit in the table like a move. */
function actionLabel(text: string): string | null {
  const woke = /^Sleeper agent woke on (\w+)/.exec(text);
  if (woke) return `Agent ${woke[1]}`;
  if (text.startsWith('Agent activation failed')) return 'Agent failed';
  if (text.startsWith('Spy hunt')) return 'Spy hunt';
  return null;
}

export function rows2(log: LogEntry[], positions: { log: readonly unknown[] }[]): Row[] {
  const steps = stepsOf(log.length, positions);
  const rows: Row[] = [];
  log.forEach((e, i) => {
    const no = Math.floor(e.ply / 2) + 1;
    const step = steps[i];
    const label = e.special ? actionLabel(e.text) : e.text;
    let row = rows[rows.length - 1];
    if (label === null) {
      if (!row) rows.push((row = { no, cells: [null, null], notes: [] }));
      row.notes.push({ text: e.text, step, color: e.color });
      return;
    }
    const col = e.color === 'w' ? 0 : 1;
    if (!row || row.no !== no || row.cells[col]) rows.push((row = { no, cells: [null, null], notes: [] }));
    row.cells[col] = { text: label, step };
  });
  return rows;
}

export function rows4(log: State4['log'], positions: { log: readonly unknown[] }[]): Row[] {
  const steps = stepsOf(log.length, positions);
  const rows: Row[] = [];
  let lastCol = ORDER.length;
  const open = () => {
    const row: Row = { no: rows.length + 1, cells: ORDER.map(() => null), notes: [] };
    rows.push(row);
    return row;
  };
  log.forEach((e, i) => {
    const step = steps[i];
    if (e.special) {
      (rows[rows.length - 1] ?? open()).notes.push({ text: e.text, step, color: e.color });
      return;
    }
    // Knocked-out players are skipped, so a new round starts whenever the order wraps.
    const col = ORDER.indexOf(e.color);
    const row = col <= lastCol ? open() : rows[rows.length - 1];
    row.cells[col] = { text: e.text, step };
    lastCol = col;
  });
  return rows;
}

/** The number of the move that led to position `step`, or 0 for the starting position. */
export function moveNumberAt(rows: Row[], step: number): number {
  let no = 0;
  for (const r of rows) {
    if ([...r.cells, ...r.notes].some((c) => c && c.step <= step && c.step > 0)) no = r.no;
  }
  return step === 0 ? 0 : no;
}
