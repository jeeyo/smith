import fs from 'node:fs';
import { EventEmitter } from 'node:events';
import { Board, WakeReason } from './board.ts';
import { boardStore } from './board-store.ts';
import { TurnHistory } from './turn-history.ts';
import { boardTools } from './board-tools.ts';
import { runChecks } from './checks.ts';
import { workPrefix, worktreeManager } from './worktree-manager.ts';
import { agreed, isPass, nextSpeaker, planners } from './brainstorm.ts';
import { turnChanges } from './turn-changes.ts';
import { recentConversation, Room } from './conversation.ts';
import { sessionChat } from './session-chat.ts';
import { sessionStore } from './session-store.ts';
import { issueTurnToken, onToolCall, revokeTurnToken } from './mcp-server.ts';
import { workerServers } from './mcp-connections.ts';
import { getAgentAdapter, TurnRequest, TurnResult } from './adapters/index.ts';
import { agentHealthEngine } from './agent-health.ts';
import { costEngine } from './cost-engine.ts';
import { resolveFor } from './catalog.ts';
import { config } from './config.ts';
import { Card, Peer, PeerId, TurnRecord } from '../shared/board.ts';
import { GoalChatMessage, Session } from '../shared/types.ts';

/**
 * Wakes idle peers when there is something for them to look at, and runs their turns.
 * It holds no opinion about the plan: which card a peer takes and what it does with it is
 * the peer's decision, made through the board tools (docs/designs/peer-board.md, section 7).
 *
 * Events: 'turn:started' / 'turn:activity' / 'turn:ended' (TurnRecord).
 */

const TICK_INTERVAL_MS = 30_000;
/** A turn may take as long as it needs, but one that gives no sign of life for this long is ended. */
const SILENCE_LIMIT_MS = 30 * 60_000;
/** A turn whose activity reads the same is announced again this often, as a sign of life. */
const ACTIVITY_INTERVAL_MS = 5000;
/** Turns in a row a peer may end without touching the board before its card is taken away. */
const MAX_SILENT_TURNS = 2;
/** Turns in a row a peer may continue a card without changing its files before it goes back. */
const MAX_STALLED_TURNS = 3;

/** Times a peer may be shown an unchanged card and leave it before it is not woken for it again. */
const MAX_LOOKS = 2;
/** Conversation carried into a turn that answers the user, and into one that works on a card. */
const ANSWER_ROOM: Room = { messages: 20, chars: 30_000, messageChars: 15_000 };
const WORK_ROOM: Room = { messages: 20, chars: 12_000, messageChars: 6000 };
/** In plan mode the conversation is the work, so much more of it is carried. */
const PLANNING_ROOM: Room = { messages: 80, chars: 640_000, messageChars: 8000 };

/** Changes when a card's files change; without a git worktree, when the card itself does. */
async function progressMark(card: Card | undefined): Promise<string | undefined> {
  if (!card) return undefined;
  const files = card.worktreePath ? await worktreeManager.fingerprint(card.worktreePath).catch(() => undefined) : undefined;
  return files ?? `card:${card.updatedAt}`;
}

const RETRY_NOTE = 'Smith keeps trying by itself. If it needs something from you, such as a login, press Re-check in the top bar afterwards.';

export type TurnRunner = (peer: Peer, request: TurnRequest) => Promise<TurnResult>;

/** Why a turn runs: the board has something for the peer, or the user wrote to it. */
type TurnReason = WakeReason | { kind: 'message'; messages: GoalChatMessage[] } | { kind: 'planning'; round: number; revision: number };

interface RunningTurn {
  record: TurnRecord;
  /** Board.offerKey of the suggested card when the turn started. */
  cardKey?: string;
  messages?: GoalChatMessage[];
  /** Set on a turn in plan mode: what there was to see when it began. */
  planning?: { round: number; revision: number };
  /** With it the CLI reaches the board as this peer. */
  token: string;
  toolCalls: number;
  /** When its activity was last announced. */
  announcedAt?: number;
  /** It has claimed a card, so the one suggested to it is free for others. */
  claimed?: boolean;
  /** Ends the turn as if it had not been: its session is gone, its worker left, or Smith quits. */
  abort: AbortController;
  /** Ends it because the user cancelled it. Unlike an aborted turn it is still recorded. */
  cancel: AbortController;
  /** The card the peer already held when a turn that answers the user began. */
  heldBefore?: string;
  /** Cards put to the user when the turn was cancelled. */
  cancelledCards?: string[];
  /** How long the CLI has given no sign of life. */
  silentMs: number;
}

export class Scheduler extends EventEmitter {
  private running: Map<string, Map<PeerId, RunningTurn>> = new Map();
  private history = new TurnHistory();
  private rotation: Map<string, number> = new Map();
  private silentTurns: Map<string, number> = new Map();
  private stalledTurns: Map<string, { peer: PeerId; turns: number }> = new Map();
  /** Cards a peer was shown and left, by `session:peer:card`. In memory: a restart asks once more. */
  private left: Map<string, { key: string; looks: number; said: string }> = new Map();
  private stopped = false;
  /** Sessions being deleted. Removing their folders takes a while, and no turn may start meanwhile. */
  private forgotten: Set<string> = new Set();
  /** Sessions whose goal is being checked now. */
  private checks: Map<string, { abort: AbortController; ended: Promise<void> }> = new Map();
  private pending: Set<string> = new Set();
  private ticking: Set<string> = new Set();
  private timer?: NodeJS.Timeout;

  /** Replaced in tests to run scripted peers instead of real CLIs. */
  turnRunner: TurnRunner = (peer, request) => getAgentAdapter(peer.harness).runTurn(request);

  /** Shortened in tests. */
  silenceLimitMs = SILENCE_LIMIT_MS;

  /** Where turns reach the board. Set once the HTTP server is listening. */
  mcpUrl = `http://127.0.0.1:${config.port}/mcp/board`;

  private wired = false;

  start() {
    this.stopped = false;
    if (!this.wired) {
      this.wired = true;
      boardStore.on('changed', ({ sessionId }) => this.poke(sessionId));
      onToolCall((ctx, tool, ok) => {
        const turn = this.running.get(ctx.sessionId)?.get(ctx.peerId);
        if (!turn) return;
        turn.toolCalls += 1;
        if (turn.toolCalls === 1) boardStore.get(ctx.sessionId).works(ctx.peerId);
        if (tool === 'card_claim' && ok) {
          turn.claimed = true;
          this.poke(ctx.sessionId);
        }
      });
    }
    if (!this.timer) {
      this.timer = setInterval(() => {
        for (const session of sessionStore.list()) {
          const data = boardStore.has(session.id) ? boardStore.get(session.id).data : undefined;
          if (data?.goal.status === 'running' || data?.brainstorm) {
            this.poke(session.id);
          }
        }
      }, TICK_INTERVAL_MS);
      this.timer.unref?.();
    }
  }

  /**
   * Starts no more turns and ends the running ones. They are aborted rather than left to fail,
   * so a quit does not count against their cards and the same peers carry on after a restart.
   */
  stop() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    for (const turns of this.running.values()) {
      for (const turn of turns.values()) turn.abort.abort();
    }
    this.running.clear();
    for (const check of this.checks.values()) check.abort.abort();
    this.checks.clear();
  }

  /** Asks for a pass over a session's board. Calls made close together are merged into one. */
  poke(sessionId: string) {
    if (this.pending.has(sessionId)) return;
    this.pending.add(sessionId);
    setImmediate(() => {
      this.pending.delete(sessionId);
      this.tick(sessionId).catch(err => console.error(`[scheduler] tick failed for ${sessionId}:`, err));
    });
  }

  /** Re-examines every running goal, for example after the agent CLIs were re-checked. */
  pokeAll() {
    for (const session of sessionStore.list()) {
      if (!boardStore.has(session.id)) continue;
      boardStore.get(session.id).letBackIn(true);
      this.poke(session.id);
    }
  }

  runningTurns(sessionId: string): TurnRecord[] {
    return Array.from(this.running.get(sessionId)?.values() || []).map(t => t.record);
  }

  recentTurns(sessionId: string): TurnRecord[] {
    return this.history.list(sessionId);
  }

  /** True while any turn of the session is in flight, or its goal is being checked. */
  isBusy(sessionId: string): boolean {
    return (this.running.get(sessionId)?.size || 0) > 0 || this.checks.has(sessionId);
  }

  /** Ends the turns of workers the user took off the team; others may take their cards at once. */
  dismissRemoved(sessionId: string) {
    const running = this.running.get(sessionId);
    const peers = boardStore.get(sessionId).data.peers;
    for (const [peerId, turn] of running || []) {
      if (peers[peerId]) continue;
      turn.abort.abort();
      running!.delete(peerId);
      Object.assign(turn.record, { endedAt: Date.now(), activity: undefined, outcome: 'failed', summary: `@${peerId} was taken off the team.` });
      this.history.add(turn.record);
      this.emit('turn:ended', turn.record);
    }
  }

  /**
   * Ends one running turn at the user's request. The card it was about waits for the user, and the
   * worker is free for other cards. False if the turn is not running, for example because it has just ended.
   */
  cancelTurn(sessionId: string, turnId: string): boolean {
    const turn = Array.from(this.running.get(sessionId)?.values() || []).find(t => t.record.id === turnId);
    if (!turn) return false;
    if (turn.cancel.signal.aborted) return true;
    const { peer, cardId } = turn.record;
    const board = boardStore.get(sessionId);
    // The CLI may take a moment to exit, and must not claim another card meanwhile.
    revokeTurnToken(turn.token);
    turn.cancel.abort();
    // Cancelling an answer leaves the card the worker held before it alone.
    const cards = board.cards().filter(c => c.owner === peer && c.state === 'claimed' && c.id !== turn.heldBefore);
    // A worker still reading the card suggested to it would otherwise be woken for it again.
    const suggested = cardId && !turn.claimed && cards.length === 0 ? board.data.cards[cardId] : undefined;
    if (suggested?.state === 'ready') cards.push(suggested);
    turn.cancelledCards = cards.map(c => c.id);
    board.turnCancelled(peer, turnId, turn.cancelledCards);
    return true;
  }

  /** Drops a deleted session, stopping its turns so they cannot write to its board again. */
  forget(sessionId: string): Promise<void> {
    this.forgotten.add(sessionId);
    for (const turn of this.running.get(sessionId)?.values() || []) turn.abort.abort();
    this.running.delete(sessionId);
    const check = this.checks.get(sessionId);
    check?.abort.abort();
    this.checks.delete(sessionId);
    this.history.delete(sessionId);
    this.rotation.delete(sessionId);
    for (const map of [this.stalledTurns, this.left]) {
      for (const key of map.keys()) {
        if (key.startsWith(`${sessionId}:`)) map.delete(key);
      }
    }
    return check?.ended || Promise.resolve();
  }

  /** The session's board, told which of its peers can run now. */
  board(sessionId: string): Board {
    const board = boardStore.get(sessionId);
    board.canRun = peer => this.harnessReady(peer);
    return board;
  }

  /** In plan mode: gives the next planner the word, or shows the user the draft once all have had theirs. */
  private plan(session: Session, board: Board, busy: Set<PeerId>) {
    const talk = board.data.brainstorm;
    if (!talk) return;
    if (Array.from(this.running.get(session.id)?.values() || []).some(t => t.planning)) return;
    board.letBackIn();

    const next = nextSpeaker(board);
    if (next) {
      // One that is answering a question of its own is waited for; the end of that turn wakes this again.
      if (busy.has(next.id)) return;
      this.startTurn(session, board, next, { kind: 'planning', round: talk.round, revision: talk.plan?.revision || 0 });
      busy.add(next.id);
      return;
    }
    if (planners(board).length === 0 || !talk.plan || talk.announced === talk.plan.revision) return;
    const { revision, questions, text } = talk.plan;
    const title = text.match(/^#\s+(.+)$/m)?.[1].trim() || 'The plan';
    const seen = agreed(board).map(id => `@${id}`).join(', ');
    board.planAnnounced();
    sessionChat.post(session.id, {
      sender: 'board',
      kind: 'plan',
      planRevision: revision,
      content:
        questions.length > 0
          ? `**${title}** (draft ${revision}). Before it is clear, the team needs to know:\n\n${questions.map((q, i) => `${i + 1}. ${q}`).join('\n')}`
          : `**${title}** (draft ${revision}) is ready${seen ? `; ${seen} stand${seen.includes(',') ? '' : 's'} behind it` : ''}. Start implementing, or say what to change.`
    });
  }

  /** Why a peer's CLI cannot run at all, if it cannot. */
  private problem(peer: Peer): string | undefined {
    return this.harnessReady(peer) ? undefined : agentHealthEngine.get(peer.harness)?.message || `${peer.harness} is not ready.`;
  }

  private harnessReady(peer: Peer): boolean {
    const health = agentHealthEngine.get(peer.harness);
    return !health || health.status === 'ready';
  }

  /** True when the peer has been shown this card as it stands now and did not take it. */
  private hasLeft(sessionId: string, peerId: PeerId, board: Board, card: Card): boolean {
    const seen = this.left.get(`${sessionId}:${peerId}:${card.id}`);
    return !!seen && seen.looks >= MAX_LOOKS && seen.key === board.offerKey(card);
  }

  /** Starts a turn for each idle peer the user has written to, whatever state the goal is in. */
  private answerMessages(session: Session, board: Board, busy: Set<PeerId>) {
    for (const peer of Object.values(board.data.peers)) {
      if (busy.has(peer.id)) continue;
      const messages = sessionChat.unanswered(session.id, peer.id);
      if (messages.length === 0) continue;
      // One that is away is asked all the same: its CLI may work again.
      const away = this.problem(peer);
      if (away) {
        this.reply(session.id, peer.id, messages, `@${peer.id} cannot answer: ${away}`, false);
        continue;
      }
      // What the user says may change its mind about cards it left.
      for (const key of this.left.keys()) {
        if (key.startsWith(`${session.id}:${peer.id}:`)) this.left.delete(key);
      }
      const held = board.cards().find(c => c.owner === peer.id && c.state === 'claimed');
      this.startTurn(session, board, peer, { kind: 'message', messages }, held?.id);
      busy.add(peer.id);
    }
  }

  private reply(sessionId: string, peerId: PeerId, messages: GoalChatMessage[], content: string, ok: boolean) {
    sessionChat.post(sessionId, {
      sender: ok ? 'agent' : 'board',
      kind: ok ? 'reply' : 'error',
      peer: peerId,
      replyTo: messages.map(m => m.id),
      content
    });
  }

  async tick(sessionId: string): Promise<void> {
    if (this.stopped || this.forgotten.has(sessionId)) return;
    if (this.ticking.has(sessionId)) {
      // A pass is already running; make sure another follows it.
      this.pending.delete(sessionId);
      setImmediate(() => this.poke(sessionId));
      return;
    }
    const session = sessionStore.get(sessionId);
    if (!session || !boardStore.has(sessionId)) return;
    const board = this.board(sessionId);

    this.ticking.add(sessionId);
    try {
      const running = this.running.get(sessionId) || new Map<PeerId, RunningTurn>();
      this.running.set(sessionId, running);
      const busy = new Set(running.keys());

      this.answerMessages(session, board, busy);
      this.plan(session, board, busy);
      board.stopIfOutOfTime();
      if (board.data.goal.status !== 'running') return;

      for (const peer of board.activePeers()) {
        const problem = busy.has(peer.id) ? undefined : this.problem(peer);
        if (problem) board.standDown(peer.id, problem);
      }
      board.letBackIn();

      // Wake idle peers in rotating order so one fast peer does not take every card.
      const peers = board.workingPeers().filter(p => !busy.has(p.id));
      const offset = this.rotation.get(sessionId) || 0;
      this.rotation.set(sessionId, offset + 1);
      const ordered = peers.map((_, i) => peers[(i + offset) % peers.length]);

      // Two peers woken for the same card would race and one would waste its turn, so each
      // is pointed at a different claimable card. It is a hint; the peer may claim another.
      const hinted = new Set<string>(Array.from(running.values()).filter(t => !t.claimed).map(t => t.record.cardId).filter(Boolean) as string[]);
      const stillIdle: PeerId[] = [];

      for (const peer of ordered) {
        if (board.data.goal.status !== 'running') break;
        const reason = board.wakeReason(peer.id);
        if (!reason) {
          stillIdle.push(peer.id);
          continue;
        }
        let cardId: string;
        if (reason.kind === 'claimable') {
          const free = reason.cardIds.find(id => !hinted.has(id) && !this.hasLeft(sessionId, peer.id, board, board.data.cards[id]));
          if (!free) {
            stillIdle.push(peer.id);
            continue;
          }
          cardId = free;
        } else {
          cardId = reason.cardId;
        }
        hinted.add(cardId);
        this.startTurn(session, board, peer, reason, cardId);
      }

      board.escalateOrphans(stillIdle, hinted);

      if (running.size === 0 && board.data.goal.status === 'running') {
        if (!this.check(session, board)) this.settle(board);
      } else if (Array.from(running).some(([id, t]) => !t.messages && !board.data.peers[id]?.failures)) {
        // Answering the user does not move the goal, and a worker that is only trying whether its
        // CLI works again may not either, so neither ends a wait.
        board.setWaiting(undefined);
      }
    } finally {
      this.ticking.delete(sessionId);
    }
  }

  /** In Goal mode, with a round's work finished: runs the checks and gives the board the results. */
  private check(session: Session, board: Board): boolean {
    if (!board.checksDue()) return false;
    if (this.checks.has(session.id)) return true;
    const abort = new AbortController();
    board.setWaiting(undefined);
    board.checksStarted();
    const ended = runChecks(session, board.data.goal.pursuit!, abort.signal)
      .then(
        found => { if (!abort.signal.aborted) board.checksDone(found.commit, found.results, found.protectedChanges); },
        err => { if (!abort.signal.aborted) board.checksFailed(err?.message || String(err)); }
      )
      .catch(err => console.error(`[scheduler] checks failed for ${session.id}:`, err))
      .finally(() => {
        if (this.checks.get(session.id)?.abort === abort) this.checks.delete(session.id);
        this.poke(session.id);
      });
    this.checks.set(session.id, { abort, ended });
    return true;
  }

  /** Nothing is running and nothing was started: work out why. */
  private settle(board: Board) {
    if (board.ensureVerifyCard()) return; // The change wakes the scheduler again.

    const open = board.openCards();
    if (open.length === 0) return;

    const active = board.activePeers();
    const removed = Object.values(board.data.peers).filter(p => p.status === 'removed');
    const whyAway = removed.map(p => `@${p.id} is away: ${p.removed?.reason || 'its CLI failed'}`).join(' ');

    if (active.length === 0) {
      board.setWaiting(
        removed.length > 0
          ? `No worker can run. ${whyAway} ${RETRY_NOTE}`
          : 'This session has no workers. Add one to continue.'
      );
      return;
    }

    const notReady = active.filter(p => !board.canRun(p));
    if (notReady.length === active.length) {
      const names = Array.from(new Set(notReady.map(p => agentHealthEngine.get(p.harness)?.name || p.harness))).join(', ');
      const details = Array.from(new Set(notReady.map(p => this.problem(p)))).join(' ');
      board.setWaiting(`No worker can run: ${names} is not ready. ${details} Check login and the binary path in App Settings, then re-check the agent CLIs.`.replace(/\s+/g, ' '));
      return;
    }

    if (!board.reviewsAreRequired() && board.waiveReviews() > 0) return; // The change wakes the scheduler, which merges the work.

    // Everyone who could take these cards has looked and left them. Waking the same peers for the
    // same cards would go on forever, so the user hears what they said and decides.
    let asked = false;
    // A review its stronger reviewers left opens to the others on a later pass, so it is not asked about yet.
    const kept = open.filter(c => c.state === 'ready' && board.workingPeers().some(p => board.strongerReviewers(p.id, c).length > 0));
    for (const card of open.filter(c => c.state === 'ready' && !kept.includes(c))) {
      const leavers = active.filter(p => this.hasLeft(board.sessionId, p.id, board, card) && board.claimBlocker(p.id, card) === null);
      if (leavers.length === 0) continue;
      const said = leavers.map(p => `@${p.id}: ${this.left.get(`${board.sessionId}:${p.id}:${card.id}`)!.said || '(nothing)'}`).join('\n\n');
      board.putToUser(card.id, `No worker took this card when it was offered. What they said:\n\n${said}\n\nHow should the team proceed?`);
      asked = true;
    }
    if (asked) return;

    if (open.some(c => c.state === 'needs_user')) {
      board.setWaiting('The team is waiting for your answer.');
      return;
    }

    // A handed-in card whose merge never ran (the server restarted, say) is merged now.
    if (boardTools.resumeMerges(board.sessionId) > 0) return;
    if (open.some(c => boardTools.isMerging(board.sessionId, c.id))) return;

    // An offer lapses by itself, on a later pass.
    const now = Date.now();
    if (open.some(c => c.offeredTo && c.offeredTo.until > now)) return;

    if (kept.length > 0) {
      board.setWaiting(`No worker of at least the author's tier has taken ${kept.map(c => c.id).join(', ')}. In a few minutes any other worker may do the review.`);
      return;
    }

    const stranded = board.strandedReviews();
    if (stranded.length > 0) {
      const why = [whyAway, ...notReady.map(p => `@${p.id} cannot work: ${this.problem(p)}`)].filter(Boolean).join(' ');
      board.setWaiting(
        `${stranded.map(c => c.targetId).join(', ')} ${stranded.length === 1 ? 'is' : 'are'} finished, but nobody can review ${stranded.length === 1 ? 'it' : 'them'}. ${why}\n\nIn Thorough mode the work waits for a reviewer. Choose Merge without review to go on without one.`,
        true
      );
      return;
    }

    // The remaining cards need a worker that is out of action; they move once it is back.
    const needed = notReady.filter(p => board.claimableFor(p.id).length > 0);
    if (needed.length > 0) {
      board.setWaiting(`The open cards need ${needed.map(p => `@${p.id}, which cannot work: ${this.problem(p)}`).join(' or ')} Once it is fixed, press Re-check in the top bar.`);
      return;
    }

    if (removed.length > 0) {
      board.setWaiting(`The open cards wait for a worker that is away. ${whyAway} ${RETRY_NOTE}`);
      return;
    }

    board.pause(
      `The team is stuck: no worker can take any of the open cards (${open.map(c => `${c.id} ${c.state}`).join(', ')}). Review the board and resume.`
    );
  }

  private startTurn(session: Session, board: Board, peer: Peer, reason: TurnReason, cardId?: string) {
    board.countTurn(peer.id);

    const card = cardId ? board.data.cards[cardId] : undefined;
    // Turns are numbered per session, also after a restart; several may run at once.
    const known = [...this.recentTurns(session.id), ...this.runningTurns(session.id)].map(t => Number(t.id.slice(1)) || 0);
    const record: TurnRecord = {
      id: `t${Math.max(0, ...known) + 1}`,
      sessionId: session.id,
      peer: peer.id,
      harness: peer.harness,
      model: peer.model,
      reason: reason.kind,
      cardId: reason.kind === 'message' || reason.kind === 'planning' ? undefined : cardId,
      startedAt: Date.now()
    };
    const turn: RunningTurn = {
      record,
      cardKey: card && board.offerKey(card),
      messages: reason.kind === 'message' ? reason.messages : undefined,
      planning: reason.kind === 'planning' ? { round: reason.round, revision: reason.revision } : undefined,
      heldBefore: reason.kind === 'message' ? cardId : undefined,
      token: issueTurnToken({ sessionId: session.id, peerId: peer.id }),
      toolCalls: 0,
      abort: new AbortController(),
      cancel: new AbortController(),
      silentMs: 0
    };
    this.running.get(session.id)!.set(peer.id, turn);
    this.emit('turn:started', record);

    // Only a turn on a card the peer already holds can show whether the card moved.
    const watched = reason.kind === 'continue' || reason.kind === 'proposal' ? card : undefined;

    // Counted in steps rather than by the clock, so a computer that slept does not end the turn.
    const silence = new AbortController();
    const step = this.silenceLimitMs / 60;
    const watch = setInterval(() => {
      turn.silentMs += step;
      if (turn.silentMs >= this.silenceLimitMs) silence.abort();
    }, step);
    watch.unref?.();

    const stop = AbortSignal.any([turn.abort.signal, turn.cancel.signal]);
    const run = async (): Promise<TurnResult> => {
      // The turn may be cancelled, its session deleted, or Smith quit, while a turn is being prepared.
      stop.throwIfAborted();
      const { cwd, scratch } = await this.turnDirectory(session, peer, reason, card);
      stop.throwIfAborted();
      turnChanges.begin(session.id, peer.id);
      if (card?.owner === peer.id && cwd === card.worktreePath) await turnChanges.track(session.id, peer.id, card);
      const request: TurnRequest = {
        prompt: reason.kind === 'planning' ? buildPlanningPrompt(session, board, peer) : buildTurnPrompt(session, board, peer, reason, cardId, scratch),
        cwd,
        model: peer.model,
        mcp: { url: this.mcpUrl, token: turn.token },
        signal: AbortSignal.any([stop, silence.signal]),
        onActivity: activity => this.noteActivity(turn, activity),
        off: session.customizations.off?.[peer.harness],
        // Skills and servers added in Smith are resolved per worker: targets and ${WORKDIR} differ.
        extraMcpServers: workerServers(session.id, resolveFor(session.customizations, peer.id, cwd).mcpServers)
      };
      return this.turnRunner(peer, request);
    };

    let before: string | undefined;
    Promise.resolve()
      .then(async () => {
        if (watched) before = await progressMark(watched);
        return run();
      })
      .catch((err): TurnResult => ({ ok: false, text: '', error: err?.message || String(err) }))
      .then(async ended => {
        clearInterval(watch);
        const result: TurnResult = silence.signal.aborted && !ended.ok
          ? { ...ended, timedOut: true, error: `The CLI gave no sign of life for ${Math.round(this.silenceLimitMs / 60_000)} minutes, so its turn was ended.` }
          : ended;
        const after = watched && before !== undefined ? await progressMark(board.data.cards[watched.id]).catch(() => undefined) : undefined;
        const holds = (id: string) => {
          const now = board.data.cards[id];
          if (!now || turn.abort.signal.aborted) return false;
          // Nobody else works on a cancelled card until the user has answered.
          return (now.owner === peer.id && now.state === 'claimed') || (now.state === 'needs_user' && !!turn.cancelledCards?.includes(id));
        };
        const changes = await turnChanges.end(session.id, peer.id, holds);
        if (changes.length > 0) turn.record.changes = changes;
        this.finishTurn(session, board, peer, turn, result);
        if (watched && before !== undefined && !turn.abort.signal.aborted) this.trackProgress(session, board, peer, watched.id, before === after);
      })
      .finally(() => {
        revokeTurnToken(turn.token);
        this.poke(session.id);
      });
  }

  private noteActivity(turn: RunningTurn, { text, problem }: { text?: string; problem?: boolean }) {
    const { record } = turn;
    if (turn.abort.signal.aborted || turn.cancel.signal.aborted || record.endedAt) return;
    // Trying in vain to reach the model is output, but no progress.
    if (!problem) turn.silentMs = 0;
    const before = record.activity;
    // Output without words after a problem means that it is over.
    const next = text ?? (before?.problem ? 'Thinking' : before?.text);
    record.activity = { text: next, at: Date.now(), ...(problem ? { problem } : {}) };
    if (before && next === before.text && Date.now() - (turn.announcedAt || 0) < ACTIVITY_INTERVAL_MS) return;
    turn.announcedAt = Date.now();
    this.emit('turn:activity', record);
  }

  /**
   * Where a turn starts. A peer that holds a card starts in its work directory. Otherwise, when
   * the session is a real worktree, it starts in its own scratch checkout of the session branch,
   * so files it writes before claiming a card cannot reach the session branch.
   */
  private async turnDirectory(session: Session, peer: Peer, reason: TurnReason, card: Card | undefined): Promise<{ cwd: string; scratch: boolean }> {
    if (reason.kind !== 'claimable' && card?.worktreePath && fs.existsSync(card.worktreePath)) {
      return { cwd: card.worktreePath, scratch: false };
    }
    if (await boardTools.isManaged(session)) {
      try {
        return { cwd: await worktreeManager.prepareLobby(session.repoPath, session.worktree.branch, peer.id, workPrefix(session.worktree)), scratch: true };
      } catch (err) {
        console.warn(`[scheduler] no scratch checkout for ${peer.id}; starting in the session worktree:`, err);
      }
    }
    return { cwd: session.worktree.path, scratch: false };
  }

  /** Counts a peer's turns on a held card that changed nothing, and takes the card back after a few. */
  private trackProgress(session: Session, board: Board, peer: Peer, cardId: string, unchanged: boolean) {
    const key = `${session.id}:${cardId}`;
    const card = board.data.cards[cardId];
    const previous = this.stalledTurns.get(key);
    if (!card || card.state !== 'claimed' || card.owner !== peer.id || !unchanged) {
      this.stalledTurns.delete(key);
      return;
    }
    const turns = previous?.peer === peer.id ? previous.turns + 1 : 1;
    if (turns >= MAX_STALLED_TURNS) {
      this.stalledTurns.delete(key);
      board.stalled(peer.id, cardId, turns);
    } else {
      this.stalledTurns.set(key, { peer: peer.id, turns });
    }
  }

  /** Remembers a card the peer was woken for and left exactly as it was. */
  private noteLeftCard(sessionId: string, board: Board, peer: Peer, turn: RunningTurn, said: string) {
    const card = turn.record.cardId ? board.data.cards[turn.record.cardId] : undefined;
    if (!card) return;
    const id = `${sessionId}:${peer.id}:${card.id}`;
    const key = board.offerKey(card);
    if (card.state !== 'ready' || key !== turn.cardKey) {
      this.left.delete(id);
      return;
    }
    const seen = this.left.get(id);
    this.left.set(id, { key, looks: seen?.key === key ? seen.looks + 1 : 1, said });
  }

  /** Posts what a planner said. Plan mode may have ended meanwhile; its words are still shown. */
  private saidInPlanning(sessionId: string, board: Board, peer: Peer, seen: { round: number; revision: number }, result: TurnResult) {
    const text = result.ok ? result.text.trim() : '';
    if (!result.ok) {
      sessionChat.post(sessionId, { sender: 'board', kind: 'error', peer: peer.id, content: `@${peer.id} could not take part: ${result.error || 'its turn failed.'}` });
    } else if (text && !isPass(text)) {
      sessionChat.post(sessionId, { sender: 'agent', kind: 'reply', peer: peer.id, content: text });
    }
    board.spoke(peer.id, seen.round, seen.revision, !result.ok);
  }

  /** Closes a turn the user cancelled. It counts against neither the worker nor the card. */
  private finishCancelled(session: Session, board: Board, peer: Peer, turn: RunningTurn) {
    const { record } = turn;
    record.outcome = 'cancelled';
    record.summary = 'Cancelled by you.';
    // Settles the messages, or the worker would be woken to answer them again.
    if (turn.messages) this.reply(session.id, peer.id, turn.messages, `You cancelled @${peer.id}'s answer.`, false);
    if (turn.planning) {
      sessionChat.post(session.id, { sender: 'board', kind: 'info', peer: peer.id, content: `You cancelled @${peer.id}'s turn. It speaks again after your next message.` });
      board.spoke(peer.id, turn.planning.round, turn.planning.revision, true);
    }
    this.history.add(record);
    this.emit('turn:ended', record);
  }

  private finishTurn(session: Session, board: Board, peer: Peer, turn: RunningTurn, result: TurnResult) {
    if (turn.abort.signal.aborted) return;
    this.running.get(session.id)?.delete(peer.id);
    const record = turn.record;
    record.endedAt = Date.now();
    delete record.activity;
    if (result.usage) {
      costEngine.recordTurn(session.id, peer.id, peer.model, result.usage, result.costUsd, record.cardId);
    }
    if (turn.cancel.signal.aborted) return this.finishCancelled(session, board, peer, turn);
    record.summary = (result.ok ? result.text : result.error || result.text || '').slice(0, 500);
    record.outcome = result.timedOut ? 'timeout' : result.ok ? 'ok' : 'failed';

    if (result.ok) board.works(peer.id);

    const silentKey = `${session.id}:${peer.id}`;

    if (turn.messages || turn.planning) {
      // A conversation that went wrong is reported in the chat, not held against a card.
    } else if (!result.ok && turn.toolCalls === 0 && !result.timedOut) {
      // The CLI does not work now, and why makes no difference: started again at once, it would
      // fail again. Idle workers with the same CLI and model would run into the same thing. (A
      // turn that went silent says only that this turn hung.)
      const busy = this.running.get(session.id);
      const alike = board.activePeers().filter(p => p.harness === peer.harness && p.model === peer.model && !busy?.has(p.id));
      const name = agentHealthEngine.get(peer.harness)?.name || peer.harness;
      board.sendAway(alike.map(p => p.id), `${name} with ${peer.model} failed: ${(result.error || 'it gave no reason').slice(-300)}`);
    } else if (!result.ok) {
      board.turnFailed(peer.id, result.error || 'The turn failed');
    } else if (turn.toolCalls === 0) {
      // A turn that never touched the board changed nothing the team can see. Repeated, it
      // usually means the board tools are not reaching this harness.
      const silent = (this.silentTurns.get(silentKey) || 0) + 1;
      this.silentTurns.set(silentKey, silent);
      if (silent >= MAX_SILENT_TURNS) {
        this.silentTurns.set(silentKey, 0);
        board.turnFailed(peer.id, `@${peer.id} ended ${silent} turns in a row without using the board tools.`);
      }
    }
    if (turn.toolCalls > 0) this.silentTurns.set(silentKey, 0);

    if (turn.planning) {
      this.saidInPlanning(session.id, board, peer, turn.planning, result);
    } else if (turn.messages) {
      const answer = result.ok ? result.text.trim() : '';
      this.reply(session.id, peer.id, turn.messages, answer || `@${peer.id} could not answer: ${result.error || 'it ended its turn without saying anything.'}`, !!answer);
    } else if (board.data.peers[peer.id]?.status === 'active') {
      // One whose CLI failed has not looked at the card, so it has not left it either.
      this.noteLeftCard(session.id, board, peer, turn, record.summary);
    }

    this.history.add(record);
    this.emit('turn:ended', record);
  }
}

// ---------------------------------------------------------------------------------------
// Turn prompt
// ---------------------------------------------------------------------------------------

/** In Goal mode: what decides that the goal is met. */
function pursuitText(board: Board): string[] {
  const pursuit = board.data.goal.pursuit;
  if (!pursuit) return [];
  return [
    '',
    '## When the goal is met',
    'After each round of work Smith runs these commands itself, one after another, in a clean checkout of what is merged. The goal is met when all of them succeed:',
    ...pursuit.checks.map(c => `- ${c}`),
    'Make them succeed by doing what the goal asks. Never weaken, skip or special-case what they test, nor the scripts and settings they use, and reject work that does.',
    ...(pursuit.protect.length > 0 ? [`The user protected these files, and card_submit refuses changes to them: ${pursuit.protect.join(', ')}`] : [])
  ];
}

function threadText(card: Card): string {
  if (card.thread.length === 0) return '  (no notes yet)';
  return card.thread
    .map(n => {
      const proposal = n.proposal ? ` [proposal ${n.id}, ${n.proposal.status}: ${JSON.stringify(n.proposal.patch)}]` : '';
      return `  - @${n.author} (${n.kind})${proposal}: ${n.text}`;
    })
    .join('\n');
}

function cardDetail(board: Board, card: Card): string {
  const deps = card.dependsOn
    .map(id => board.data.cards[id])
    .filter(Boolean)
    .map(d => `  - ${d.id} [${d.state}] ${d.title}${d.result?.summary ? ` — ${d.result.summary}` : ''}`);
  return [
    `Card ${card.id} (${card.kind}, ${card.state}): ${card.title}`,
    card.description ? `Description: ${card.description}` : '',
    `Acceptance:\n${card.acceptance.map(a => `  - ${a}`).join('\n')}`,
    `File scope: ${card.fileScope.join(', ')}`,
    card.worktreePath ? `Work directory: ${card.worktreePath}` : '',
    card.targetId ? `Concerns card: ${card.targetId}` : '',
    deps.length > 0 ? `Depends on:\n${deps.join('\n')}` : '',
    `Thread:\n${threadText(card)}`
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * What was said in the chat before this turn. Everybody hears the same conversation, except that
 * a reviewer gets only its own exchanges, to judge the work with fresh eyes.
 */
function conversationText(sessionId: string, peerId: PeerId, reason: TurnReason, card?: Card): string {
  if (reason.kind === 'message') {
    const asking = new Set(reason.messages.map(m => m.id));
    return recentConversation(sessionId, ANSWER_ROOM, m => !asking.has(m.id));
  }
  const own = (m: GoalChatMessage) => !!m.to?.includes(peerId) || m.peer === peerId;
  // What the board announced is on the board.
  return recentConversation(sessionId, WORK_ROOM, m => (m.sender === 'user' || m.sender === 'agent') && (card?.kind !== 'review' || own(m)));
}

function messageInstructions(board: Board, messages: GoalChatMessage[], held?: Card): string {
  return [
    '## Answer the user now',
    ...messages.map(m => `User: ${m.content}`),
    '',
    'The text you finish this turn with is posted to the user as your reply. Answer them directly and briefly, in their language. Read the board and the files first if the answer depends on them.',
    board.data.goal.status === 'running'
      ? 'If they ask for work or a change of plan, use the board tools: note it on the card it concerns, edit or claim a card, or create one. Then say what you did.'
      : `The goal is ${board.data.goal.status}, so no card can be worked right now. Reading, reviewing, running commands and explaining need no card: do that now and give the whole result in your reply. If they ask for changes to files, tell them to ${board.data.goal.status === 'paused' ? 'resume the goal' : 'send it without tagging a worker and with Build selected, or with Plan to think it through first; a message that tags a worker never starts work'}.`,
    held ? `You still hold ${held.id}. You do not have to finish it in this turn; you will be woken again to continue it.` : ''
  ]
    .filter(Boolean)
    .join('\n');
}

/** What a planner is told for its turn in plan mode. */
export function buildPlanningPrompt(session: Session, board: Board, peer: Peer): string {
  const talk = board.data.brainstorm!;
  const others = planners(board).filter(p => p.id !== peer.id);
  const again = talk.seen[peer.id]?.round === talk.round;
  const settled = board.planSettled(peer.id);
  const talkText = recentConversation(session.id, PLANNING_ROOM);
  const workers = Object.values(board.data.peers).map(p => `@${p.id} (${p.harness} · ${p.model}, tier ${p.tier})`).join(', ');
  return [
    `You are @${peer.id}. The user wants to think a goal through before anything is built, and you plan it with them${others.length > 0 ? ` together with ${others.map(p => `@${p.id}`).join(', ')}, as equals. You speak one after another and read what the others said` : ''}.`,
    '',
    `Repository: you start in a scratch copy of it. Read whatever you need to give grounded advice. Change nothing: files written there are thrown away, and nothing is built until the user approves the plan.`,
    ...earlierWork(session),
    `Workers who will carry the plan out: ${workers}`,
    '',
    '## The conversation',
    talkText,
    '',
    talk.plan ? `## The shared draft (revision ${talk.plan.revision}, by ${talk.plan.by === 'user' ? 'the user' : `@${talk.plan.by}`})\n${talk.plan.text}` : '## The shared draft\n(nothing written yet)',
    talk.plan?.questions.length ? `\nQuestions open for the user:\n${talk.plan.questions.map(q => `- ${q}`).join('\n')}` : '',
    '',
    '## Your turn',
    settled
      ? `@${talk.plan!.by} has written the draft above and leaves nothing open. Check it against what the user said and against the repository. If it is right, answer with the single word PASS. Wording, order and detail the workers can settle themselves are no reason to change it. If something is wrong or missing, or there is a clearly better way, correct that and nothing else with plan_write, whose \`objection\` names it, and tell the user in a sentence or two.`
      : again
      ? 'You have already spoken since the user last wrote, and the draft was changed after that. If it is right, answer with the single word PASS. Otherwise correct it with plan_write and say in a sentence or two what you changed and why.'
      : [
          '- Answer what the user said. Bring your own view: a better option, a risk, a case nobody mentioned. Say so when you disagree with another planner, and why.',
          '- Do not repeat what others said. If you have nothing to add, answer with the single word PASS.',
          '- Ask the user only what you cannot find out from the repository and what changes the plan. Give the options and the one you recommend.',
          '- Once there is enough to write down, save it with the board tool plan_write (your client may show it as mcp__board__plan_write). It replaces the whole draft. Put the open questions of all planners in its `questions`, and drop the ones the user has answered.'
        ].join('\n'),
    '',
    'The plan ends with a task list in this form. The team works from it without having heard this conversation, so each card must say all it needs:',
    '```smith-tasks\n{"verify": ["command that proves the goal is met"], "tasks": [{"id": "a", "title": "...", "description": "what to do and why", "acceptance": ["how to tell it is finished"], "fileScope": ["src/a.ts"], "dependsOn": []}]}\n```',
    'Cards that can run at the same time must not share files.',
    '',
    'The text you end your turn with is posted in the conversation under your name. Keep it short and in the language of the user; do not paste the draft into it, they can open it.',
    conventions(session, peer)
  ].join('\n');
}

/** On a branch the user already had, "review this" means what is on it, which a peer cannot tell from the board. */
function earlierWork({ worktree }: Session): string[] {
  if (!worktree.startCommit) return [];
  return [`The session continues the existing branch ${worktree.branch}, which had work on it before this goal. See all of it with: git diff ${worktree.baseBranch}...HEAD`];
}

/** The skills chosen for a peer, as its prompt states them. */
function conventions(session: Session, peer: Peer): string {
  const skills = resolveFor(session.customizations, peer.id, session.worktree.path).skills.map(s => `- ${s.name}${s.path ? ` (package: ${s.path}/SKILL.md; resolve scripts, references and assets relative to ${s.path})` : ''}: ${s.instructions}`);
  return skills.length > 0 ? `\n## Team conventions\n${skills.join('\n')}` : '';
}

/**
 * Everything a peer is told for one turn. It carries one line per card and the full thread
 * of only the card in hand, so it grows with the number of cards and not with the discussion.
 */
export function buildTurnPrompt(session: Session, board: Board, peer: Peer, reason: Exclude<TurnReason, { kind: 'planning' }>, cardId?: string, scratch = false): string {
  const card = cardId ? board.data.cards[cardId] : undefined;
  const team = Object.values(board.data.peers)
    .map(p => `@${p.id} (${p.harness} · ${p.model}, tier ${p.tier}${p.status === 'removed' ? ', away' : ''})`)
    .join(', ');

  let why: string;
  if (reason.kind === 'message') {
    why = 'The user wrote to you in the session conversation. Their message is at the end of this prompt.';
  } else if (reason.kind === 'proposal') {
    why = `Another peer proposed a change to ${cardId}, which you hold. Read the proposal in the card's thread, answer it with proposal_answer, then carry on with the card.`;
  } else if (reason.kind === 'continue') {
    why = `You hold ${cardId} and it is not finished. An earlier turn of yours started it; the thread and the files in its work directory show how far it got. Finish it and submit, or release or block it with a reason.`;
  } else {
    const others = reason.cardIds.filter(id => id !== cardId);
    why = `There is work you may take. Suggested: ${cardId}${others.length > 0 ? ` (you could also take ${others.join(', ')})` : ''}. Claim one card with card_claim, do it, and submit it.`;
  }

  const conversation = conversationText(session.id, peer.id, reason, card);

  return [
    `You are @${peer.id}, one of the peers working as a team on a shared goal. Nobody is in charge. The team coordinates only through the board, which you reach with the "board" MCP tools (board_read, card_claim, card_submit and the rest; your client may show them with a prefix such as mcp__board__).`,
    '',
    '## Goal',
    board.data.goal.text || '(no goal has been set yet)',
    board.data.goal.specPath ? `\nThe approved spec is at ${board.data.goal.specPath}. Read it. You may not change it.` : '',
    ...pursuitText(board),
    '',
    '## Why you were woken',
    why,
    '',
    `## Board (planVersion ${board.data.planVersion}, review mode: ${board.data.reviewMode})`,
    board.summaryLines().join('\n') || '(no cards)',
    '',
    `Team: ${team}`,
    `Repository: ${session.repoPath}`,
    `Session worktree (the merged result of finished cards): ${session.worktree.path}`,
    ...earlierWork(session),
    ...(scratch
      ? ['You start in a scratch copy of the session branch. It is reset before your next turn and nothing written there is kept: claim a card first and make changes only in the directory card_claim gives you.']
      : []),
    '',
    card ? `## The card in hand\n${cardDetail(board, card)}` : '',
    '',
    '## How the team works',
    '- You start every turn with no memory of earlier turns. What you know is this prompt, the spec, the files, the board and the chat, which you can look up with conversation_tail, conversation_grep and conversation_read. Before your turn ends, write anything the next reader needs as a card note or in your submit summary.',
    '- Claim a card before working on it. Hold one card at a time. Work only in the directory card_claim gives you, and only on files inside the card\'s scope.',
    '- Do not run git commit, merge, branch or checkout. card_submit commits your changes, checks them against the scope, and merges them or sends them for review.',
    '- If the plan is wrong, change it: card_create, card_split, card_edit, card_cancel. These need the planVersion shown above; if the plan has moved, call board_read and decide again. A change to a card another peer holds becomes a proposal for them to answer.',
    '- If your card needs something that is not there yet, create a card for it and call card_block with that card in waitFor.',
    '- If a card is too big, split it. If you cannot do it, release it with the reason, or offer it to a better-suited peer with card_delegate.',
    '- If the spec is wrong or unclear, or only the user can decide, call ask_user with one question. Never work around the spec.',
    '- On a review card: read the diff and the files, judge them against the acceptance criteria and the spec, change nothing, and finish with review_verdict.',
    '- On a verify card: run the commands, report each exit code in your summary, and submit with passed true or false. If it fails, create cards for what is wrong before you submit.',
    '- End your turn once your card is submitted, released, blocked or handed to the user, or when there is nothing useful for you to do.',
    `- A card you keep for ${MAX_STALLED_TURNS} turns in a row without changing any of its files goes back to the board. If you are stuck, release, block or split it, or ask the user.`,
    conventions(session, peer),
    conversation
      ? `\n## The conversation so far\n${reason.kind === 'message' ? '' : 'This is background. The goal, the spec and the cards say what to do, and a message to another worker is for that worker.\n\n'}${conversation}`
      : '',
    reason.kind === 'message' ? `\n${messageInstructions(board, reason.messages, card)}` : ''
  ]
    .filter(line => line !== undefined)
    .join('\n');
}

export const scheduler = new Scheduler();
