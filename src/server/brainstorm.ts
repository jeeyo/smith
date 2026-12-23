import { Board } from './board.ts';
import { Peer, PeerId } from '../shared/board.ts';

/**
 * Plan mode: the strongest workers think a goal through with the user before any card exists
 * (docs/designs/peer-board.md, section 13). They speak one at a time, so each builds on what the
 * others said, and share one draft. Who speaks next follows from what each has already seen;
 * nobody leads.
 */

/** Turns a planner may take on one user message, so two that disagree wait for the user to settle it. */
const MAX_LOOKS = 2;

/** Every worker of the highest tier that can run now. */
export function planners(board: Board): Peer[] {
  const peers = board.workingPeers();
  const top = Math.max(...peers.map(p => p.tier));
  return peers.filter(p => p.tier === top);
}

/** Who should speak now, or undefined when it is the user's turn. */
export function nextSpeaker(board: Board): Peer | undefined {
  const talk = board.data.brainstorm;
  if (!talk) return undefined;
  const team = planners(board);
  // A different planner opens each time, so the first word is not always the same one's.
  const ordered = team.map((_, i) => team[(i + talk.round - 1) % team.length]);
  const seen = (p: Peer) => talk.seen[p.id];
  return (
    ordered.find(p => (seen(p)?.round || 0) < talk.round) ||
    ordered.find(p => seen(p)!.revision < (talk.plan?.revision || 0) && seen(p)!.looks < MAX_LOOKS)
  );
}

/** The planners that have seen the plan as it stands, its author included. */
export function agreed(board: Board): PeerId[] {
  const talk = board.data.brainstorm;
  if (!talk?.plan) return [];
  return Object.keys(talk.seen).filter(id => talk.seen[id].revision === talk.plan!.revision);
}

/**
 * A planner with nothing to add ends its turn with this word, and nothing is posted. Some CLIs
 * print what the agent said while it was checking as well, so the word may follow other lines.
 */
export const isPass = (text: string) => /^\W*pass\W*$/i.test(text.trim()) || /\n\W*PASS\W*$/.test(text.trim());
