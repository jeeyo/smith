import { Card, PeerId, TurnChange } from '../shared/board.ts';
import { worktreeManager } from './worktree-manager.ts';

/**
 * Records what each turn changes. A card's worktree is removed once the card is merged, so the
 * files are saved as git trees when a peer gets a card and when it hands the card on; the two
 * can be compared for as long as the repository keeps the objects.
 *
 * Nothing here may fail a turn: a change that cannot be recorded is only missing from the view.
 */

interface Tracked {
  cardId: string;
  dir: string;
  from: string;
  to?: string;
}

class TurnChanges {
  private turns: Map<string, Tracked[]> = new Map();

  private key = (sessionId: string, peerId: PeerId) => `${sessionId}:${peerId}`;

  /** Opens a turn. Claims made outside one, by an external client say, are not recorded. */
  begin(sessionId: string, peerId: PeerId) {
    this.turns.set(this.key(sessionId, peerId), []);
  }

  /** The peer starts on a card's files. Only cards with a branch of their own have any. */
  async track(sessionId: string, peerId: PeerId, card: Card) {
    const turn = this.turns.get(this.key(sessionId, peerId));
    if (!turn || !card.branch || !card.worktreePath) return;
    try {
      turn.push({ cardId: card.id, dir: card.worktreePath, from: await worktreeManager.snapshot(card.worktreePath) });
    } catch (err) {
      console.warn(`[turn-changes] ${card.id} will not show what this turn changed:`, err);
    }
  }

  /** Saves the files as they are now, before the peer may lose the card or its worktree. */
  async mark(sessionId: string, peerId: PeerId, cardId: string) {
    const change = this.turns.get(this.key(sessionId, peerId))?.filter(c => c.cardId === cardId).pop();
    if (!change) return;
    try {
      change.to = await worktreeManager.snapshot(change.dir);
    } catch {
      // The worktree is gone; what was marked before stands.
    }
  }

  /** Closes a turn and returns its changes. `holds` tells which cards the peer still has. */
  async end(sessionId: string, peerId: PeerId, holds: (cardId: string) => boolean): Promise<TurnChange[]> {
    const key = this.key(sessionId, peerId);
    const turn = this.turns.get(key) || [];
    // Files of a card the peer gave up may already be changed by its next holder.
    for (const cardId of new Set(turn.map(c => c.cardId))) {
      if (holds(cardId)) await this.mark(sessionId, peerId, cardId);
    }
    this.turns.delete(key);
    return turn.flatMap(({ cardId, from, to }) => (to && to !== from ? [{ cardId, from, to }] : []));
  }
}

export const turnChanges = new TurnChanges();
