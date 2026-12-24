export type Color = 'w' | 'b';
export type Kind = 'K' | 'Q' | 'R' | 'B' | 'N' | 'P';
export type PromoKind = 'Q' | 'R' | 'B' | 'N';

export interface Piece {
  id: string;
  color: Color;
  kind: Kind;
  /** Started the game as a pawn (spies and accusations target these). */
  wasPawn: boolean;
  /** Carries the hidden queen power. */
  secretQueen: boolean;
  /** The secret queen power has been used (piece is now a public queen). */
  revealed: boolean;
  moved: boolean;
}

export interface Settings {
  shrink: boolean;
  /** Full moves (one per player) between collapses. */
  shrinkEvery: number;
  secretQueen: boolean;
  sleeperAgent: boolean;
  spyHunt: boolean;
  mines: boolean;
  minesPerPlayer: number;
  /** Shuffle the back-rank pieces. Every game gets its own arrangement. */
  randomStart: boolean;
  /** This game's back rank, a-file to h-file, once dealt (random start only). */
  backRank?: Kind[];
}

export interface Mine {
  sq: number;
  owner: Color;
}

/** agents[c] is the spy that player c planted among the opponent's pawns. */
export interface Agent {
  targetId: string | null;
  status: 'hidden' | 'busted' | 'active';
  /** The owner tried to wake a busted agent, so they now know it was caught. */
  known?: boolean;
}

export interface Accusation {
  pieceId: string;
  correct: boolean;
}

export type MoveFlag = 'normal' | 'double' | 'ep' | 'castleK' | 'castleQ' | 'promo';

export interface Move {
  from: number;
  to: number;
  flag: MoveFlag;
  /** Only possible thanks to the hidden queen power — using it reveals the piece. */
  secret: boolean;
}

export type EventKind =
  | 'mine'
  | 'disarm'
  | 'collapse'
  | 'reveal'
  | 'secret-captured'
  | 'agent'
  | 'agent-failed'
  | 'defect'
  | 'accuse'
  | 'check';

export interface GameEvent {
  kind: EventKind;
  text: string;
  sq?: number;
}

export interface LogEntry {
  ply: number;
  color: Color;
  text: string;
  special?: boolean;
}

export interface Result {
  winner: Color | null;
  reason: string;
}

export interface SetupChoice {
  secretQueenId: string | null;
  agentTargetId: string | null;
  mines: number[];
}

export interface GameState {
  settings: Settings;
  board: (Piece | null)[];
  turn: Color;
  ply: number;
  /** Active board is the square [lo..hi] x [lo..hi]. */
  lo: number;
  hi: number;
  ep: number | null;
  mines: Mine[];
  agents: Record<Color, Agent>;
  accused: Record<Color, Accusation | null>;
  /** captured[c] = pieces removed by player c (captures and their mines). */
  captured: Record<Color, Piece[]>;
  /** Pieces lost to the collapsing board. */
  voided: Piece[];
  lastMove: { from: number; to: number } | null;
  log: LogEntry[];
  events: GameEvent[];
  eventSeq: number;
  result: Result | null;
  /** Which piece each player crowned (kept for the end-of-game reveal). */
  secretQueenIds: Record<Color, string | null>;
}
