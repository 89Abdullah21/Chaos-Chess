import { AgentIcon, CollapseIcon, CrownIcon, MineIcon, SearchIcon } from './icons';
import { Modal } from './Modal';

export const RULES = [
  {
    key: 'shrink',
    icon: CollapseIcon,
    title: 'Collapsing Board',
    short: 'Every few moves the outer ring falls away.',
    long: 'The outer ring of squares disappears on a fixed schedule (8×8 → 6×6 → 4×4). The doomed ring glows red for the last two moves. Any piece standing on it is lost — and if it\'s your king, you lose the game.',
  },
  {
    key: 'secretQueen',
    icon: CrownIcon,
    title: 'Secret Queen',
    short: 'One of your pieces secretly moves like a queen.',
    long: 'Before the game you secretly crown one piece (not your king or queen). It can always make its normal moves — or, whenever you like, a queen move: select it, then tap the square you want. The board only marks its normal moves, so nobody watching can tell. The first queen move reveals it for good. Your opponent can\'t see its hidden reach, so their king may walk into it… and a captured king ends the game.',
  },
  {
    key: 'sleeperAgent',
    icon: AgentIcon,
    title: 'Sleeper Agent',
    short: 'Plant a spy among your opponent\'s pawns.',
    long: 'Pick one enemy pawn as your sleeper agent. From move 10 on, you can spend your turn to wake it — it switches to your side on the spot (and can move from your next turn). If it gets captured or falls off the board first, it\'s lost.',
  },
  {
    key: 'spyHunt',
    icon: SearchIcon,
    title: 'Spy Hunt',
    short: 'One chance to unmask the spy among your pawns.',
    long: 'Once per game, spend your turn to accuse one of your own pawns. If you\'re right, the enemy agent is neutralized — silently. Your opponent isn\'t told, and finds out only when their activation fails, wasting their turn.',
  },
  {
    key: 'mines',
    icon: MineIcon,
    title: 'Hidden Mines',
    short: 'Two hidden mines on the opponent\'s half.',
    long: 'Hide two mines on the empty middle rows of your opponent\'s half. An enemy piece that ends its move on one is destroyed (sliding over is safe). Your own pieces are always safe. Kings are immune — they disarm the mine instead.',
  },
] as const;

export type RuleKey = (typeof RULES)[number]['key'];

export function FourPlayerRules() {
  return (
    <ul className="plain-list">
      <li>Free-for-all: everyone plays against everyone. Turns go clockwise — Red, Blue, Yellow, Green.</li>
      <li>Pieces move as in normal chess. Castling works on each side; there is no en passant.</li>
      <li>Pawns promote to a queen when they reach the 8th rank — the far edge of the centre.</li>
      <li>A player who is checkmated or stalemated on their turn is out, and their pieces leave the board.</li>
      <li>The last king standing wins. Points show the value of the pieces each player has captured.</li>
    </ul>
  );
}

export function HowToPlay({ onClose }: { onClose: () => void }) {
  return (
    <Modal onClose={onClose} wide>
      <h2>How to play</h2>
      <p className="muted">
        Normal chess rules apply — checkmate the enemy king to win. These twists change everything:
      </p>
      <div className="rule-list">
        {RULES.map((r) => (
          <div className="rule-row" key={r.key}>
            <div className="rule-icon">
              <r.icon size={20} />
            </div>
            <div>
              <h4>{r.title}</h4>
              <p>{r.long}</p>
            </div>
          </div>
        ))}
      </div>
      <p className="muted">
        <strong>Random pieces.</strong> In this game type the back-row pieces are shuffled before every game. Both
        players get the same arrangement, pawns start as usual, and there is no castling.
      </p>
      <div className="callout">
        <strong>Pass &amp; play tip.</strong> Secrets are never shown on the board. On your turn, press{' '}
        <em>Show my secrets</em> to see your crown, agent and mines. They hide again automatically when your turn ends. Your secret queen can
        make queen moves whether they are shown or not.
      </div>
      <div className="modal-actions">
        <button className="btn primary" onClick={onClose}>
          Got it
        </button>
      </div>
    </Modal>
  );
}
