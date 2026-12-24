import {
  BoardData,
  BoardLogEntry,
  Card,
  CardInput,
  CardPatch,
  CardState,
  CheckResult,
  DEFAULT_REVIEW_LIMITS,
  DiffStat,
  GoalTerms,
  HarnessId,
  LIMITS,
  Note,
  NoteKind,
  Peer,
  PeerId,
  Pursuit,
  ReviewLimits,
  ReviewMode,
  Round,
  SpecTasks,
  Tier
} from '../shared/board.ts';

/**
 * The board is the only state a team of peers shares. This class holds the cards and the
 * referee rules that accept or reject a change. It never proposes a change itself, and it
 * performs no I/O: git work and persistence are done by its callers.
 * See docs/designs/peer-board.md, sections 4 and 5.
 */

export type BoardErrorCode =
  | 'not_found'
  | 'bad_state'
  | 'not_owner'
  | 'not_allowed'
  | 'stale'
  | 'scope_conflict'
  | 'out_of_scope'
  | 'limit'
  | 'invalid';

export class BoardError extends Error {
  constructor(public code: BoardErrorCode, message: string, public detail?: unknown) {
    super(message);
    this.name = 'BoardError';
  }
}

type Actor = PeerId | 'board' | 'user' | 'spec';

const RESOLVED: CardState[] = ['done', 'cancelled'];
const NO_REVIEWER = 'Not reviewed: no worker other than its author can run right now.';

// ---------------------------------------------------------------------------------------
// File scopes
// ---------------------------------------------------------------------------------------

function normalizeScope(pattern: string): string {
  // macOS and typed text may spell the same accented name differently.
  const p = pattern.trim().normalize('NFC').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  return p === '.' ? '*' : p;
}

/** The most alternatives one pattern may stand for, so a pathological one cannot stall the server. */
const MAX_ALTERNATIVES = 64;

/** "src/*.{ts,tsx}" → "src/*.ts", "src/*.tsx". Braces without a comma are part of the name. */
function expandBraces(pattern: string): string[] {
  let done: string[] = [];
  let open = [pattern];
  while (open.length > 0 && done.length + open.length <= MAX_ALTERNATIVES) {
    const next: string[] = [];
    for (const p of open) {
      const m = p.match(/^(.*?)\{([^{}]*,[^{}]*)\}(.*)$/);
      if (m) next.push(...m[2].split(',').map(option => m[1] + option.trim() + m[3]));
      else done.push(p);
    }
    open = next;
  }
  return done.concat(open);
}

/** Splits "**" inside a name, as in "src/**.ts", into alternatives where it is a segment of its own. */
function expandSegment(segment: string): string[][] {
  const at = segment === '**' ? -1 : segment.indexOf('**');
  if (at < 0) return [[segment]];
  const before = segment.slice(0, at);
  const after = segment.slice(at).replace(/^\*+/, '');
  return expandSegment(`*${after}`).flatMap(rest => [
    [before + rest[0], ...rest.slice(1)],
    [`${before}*`, '**', ...rest]
  ]).slice(0, MAX_ALTERNATIVES);
}

/**
 * A scope pattern as lists of path segments, any of which may match. "**" stands for any number
 * of segments; "*" and "?" match within one. A plain path covers itself and everything under it,
 * and so does one ending in "/*", which is what authors mean by it.
 */
function scopePaths(pattern: string): string[][] {
  return expandBraces(normalizeScope(pattern)).flatMap(p => {
    if (['', '*', '**', '**/*'].includes(p)) return [['**']];
    const subtree = p.match(/^([^*?]+)\/\*{1,2}(\/\*)?$/);
    if (subtree) return [[...subtree[1].split('/'), '**']];
    const segments = p.split('/');
    if (!/[*?]/.test(p)) return [[...segments, '**']];
    return segments.reduce<string[][]>(
      (paths, segment) => paths.flatMap(path => expandSegment(segment).map(s => [...path, ...s])).slice(0, MAX_ALTERNATIVES),
      [[]]
    );
  });
}

/**
 * Whether two sequences of tokens, each possibly holding wildcards that stand for any number of
 * tokens, can describe the same thing.
 */
function intersects<T>(a: ArrayLike<T>, b: ArrayLike<T>, isWildcard: (t: T) => boolean, same: (x: T, y: T) => boolean): boolean {
  // reachable[j]: the tokens of `a` read so far can equal the first j tokens of `b`.
  let reachable = [true];
  for (let j = 0; j < b.length; j++) reachable[j + 1] = reachable[j] && isWildcard(b[j]);
  for (let i = 0; i < a.length; i++) {
    const wild = isWildcard(a[i]);
    const next = [reachable[0] && wild];
    for (let j = 0; j < b.length; j++) {
      // A wildcard stands for nothing, or takes in one more token of the other side.
      next[j + 1] = wild || isWildcard(b[j]) ? next[j] || reachable[j + 1] : reachable[j] && same(a[i], b[j]);
    }
    reachable = next;
  }
  return reachable[b.length];
}

const namesIntersect = (a: string, b: string) => intersects(a, b, c => c === '*', (x, y) => x === y || x === '?' || y === '?');
const pathsIntersect = (a: string[], b: string[]) => intersects(a, b, s => s === '**', namesIntersect);

/** True when `file` (repo-relative) is covered by at least one scope pattern. */
export function matchesScope(file: string, scope: string[]): boolean {
  const path = normalizeScope(file).split('/');
  return scope.some(pattern => scopePaths(pattern).some(p => pathsIntersect(path, p)));
}

/**
 * "src/a.ts" covers what is under it in case it is a folder. Against a pattern such as
 * "**\/*.test.ts" that would make every file clash, so there a name with an extension is a file.
 */
function asFile(path: string[], other: string[]): string[] {
  const wild = (segments: string[]) => segments.some(s => /[*?]/.test(s));
  const named = path.slice(0, -1);
  const isFile = path.at(-1) === '**' && !wild(named) && /[^.]\.[^.]+$/.test(named.at(-1) || '');
  return isFile && wild(other.slice(0, -1)) ? named : path;
}

/** True when some file could be covered by both patterns. */
function patternsOverlap(a: string, b: string): boolean {
  const others = scopePaths(b);
  return scopePaths(a).some(x => others.some(y => pathsIntersect(asFile(x, y), asFile(y, x))));
}

export function scopesOverlap(a: string[], b: string[]): [string, string] | null {
  for (const x of a) {
    for (const y of b) {
      if (patternsOverlap(x, y)) return [x, y];
    }
  }
  return null;
}

// ---------------------------------------------------------------------------------------
// Board
// ---------------------------------------------------------------------------------------

export interface BoardHooks {
  /** Called after every accepted change, with the log entry that describes it. */
  onChange?: (entry: BoardLogEntry, board: Board) => void;
}

export interface SubmitInput {
  summary: string;
  /** Changed files and line count on the card's branch; omitted when there is no git worktree. */
  diff?: DiffStat;
  requestReview?: boolean;
  /** Verify cards only. */
  passed?: boolean;
}

const RESUME_OR_STOP = 'Resume to give it as much again, or stop here and keep what is finished.';
const failure = (r: CheckResult) => (r.exitCode === undefined ? `was stopped after ${Math.round(r.seconds / 60)} minutes` : `exited with ${r.exitCode}`);

export type SubmitOutcome =
  | { outcome: 'done' }
  | { outcome: 'review'; reviewCardId: string }
  | { outcome: 'merge' }
  | { outcome: 'verify_failed' };

export type WakeReason =
  | { kind: 'proposal'; cardId: string }
  | { kind: 'continue'; cardId: string }
  | { kind: 'claimable'; cardIds: string[] };

export function emptyBoard(sessionId: string): BoardData {
  return {
    sessionId,
    version: 0,
    planVersion: 0,
    cards: {},
    order: [],
    peers: {},
    reviewMode: 'normal',
    limits: {},
    goal: { text: '', status: 'idle', verifyCommands: [] },
    counters: { nextCard: 1, nextNote: 1, planEdits: 0, turns: 0 }
  };
}

export class Board {
  constructor(public data: BoardData, private hooks: BoardHooks = {}, private now: () => number = Date.now) {
    // Older builds saved every limit, defaults included. Only a changed review limit is kept.
    this.data.limits = Object.fromEntries(
      Object.entries(DEFAULT_REVIEW_LIMITS)
        .map(([key, normal]) => [key, this.data.limits?.[key as keyof ReviewLimits], normal])
        .filter(([, value, normal]) => value !== undefined && value !== normal)
    );
  }

  get sessionId(): string {
    return this.data.sessionId;
  }

  // ---- internals ------------------------------------------------------------------------

  private record(actor: Actor, action: string, extra: { cardId?: string; reason?: string; detail?: string; plan?: boolean } = {}) {
    this.data.version += 1;
    if (extra.plan) this.data.planVersion += 1;
    const entry: BoardLogEntry = {
      version: this.data.version,
      at: this.now(),
      actor,
      action,
      cardId: extra.cardId,
      reason: extra.reason,
      detail: extra.detail
    };
    this.hooks.onChange?.(entry, this);
  }

  card(cardId: string): Card {
    const card = this.data.cards[cardId];
    if (!card) throw new BoardError('not_found', `Card ${cardId} does not exist`);
    return card;
  }

  private peer(peerId: PeerId): Peer {
    const peer = this.data.peers[peerId];
    if (!peer) throw new BoardError('not_found', `Peer ${peerId} is not on this team`);
    return peer;
  }

  private activePeer(peerId: PeerId): Peer {
    const peer = this.peer(peerId);
    if (peer.status !== 'active') throw new BoardError('not_allowed', `Peer ${peerId} is not on the team right now`);
    return peer;
  }

  cards(): Card[] {
    return this.data.order.map(id => this.data.cards[id]).filter(Boolean);
  }

  private addNote(card: Card, author: Note['author'], kind: NoteKind, text: string, proposal?: Note['proposal']): Note {
    const note: Note = {
      id: `n${this.data.counters.nextNote++}`,
      author,
      at: this.now(),
      kind,
      // Peers' texts were checked when they came in, and the user's are kept whole.
      text: author === 'board' && text.length > 2 * LIMITS.noteChars ? text.slice(0, 2 * LIMITS.noteChars) + ' …[truncated]' : text,
      proposal
    };
    card.thread.push(note);
    card.updatedAt = note.at;
    return note;
  }

  private depsResolved(card: Card): boolean {
    return card.dependsOn.every(id => {
      const dep = this.data.cards[id];
      return !dep || RESOLVED.includes(dep.state);
    });
  }

  private setReady(card: Card) {
    card.owner = undefined;
    if (this.depsResolved(card)) {
      card.state = 'ready';
      card.readySince = this.now();
      card.blocker = undefined;
    } else {
      card.state = 'blocked';
      card.readySince = undefined;
    }
    card.updatedAt = this.now();
  }

  /** Re-evaluates blocked cards after a card is resolved. */
  private unblockDependants() {
    for (const card of this.cards()) {
      if (card.state === 'blocked' && this.depsResolved(card)) {
        card.state = 'ready';
        card.readySince = this.now();
        card.blocker = undefined;
        card.updatedAt = this.now();
        this.addNote(card, 'board', 'decision', 'Unblocked: everything this card was waiting for is finished.');
      }
    }
  }

  private wouldCycle(cardId: string, dependsOn: string[]): boolean {
    const seen = new Set<string>();
    const stack = [...dependsOn];
    while (stack.length) {
      const id = stack.pop()!;
      if (id === cardId) return true;
      if (seen.has(id)) continue;
      seen.add(id);
      const c = this.data.cards[id];
      if (c) stack.push(...c.dependsOn);
    }
    return false;
  }

  private checkDeps(cardId: string | null, dependsOn: string[]) {
    for (const id of dependsOn) {
      if (!this.data.cards[id]) throw new BoardError('invalid', `Dependency ${id} does not exist`);
    }
    if (cardId && this.wouldCycle(cardId, dependsOn)) {
      throw new BoardError('invalid', `Those dependencies would make ${cardId} wait on itself`);
    }
  }

  private checkPlanVersion(planVersion: number | undefined) {
    if (planVersion === undefined || planVersion !== this.data.planVersion) {
      throw new BoardError(
        'stale',
        `The plan changed since you read it (you sent planVersion ${planVersion ?? 'none'}, it is now ${this.data.planVersion}). Call board_read and decide again.`,
        { planVersion: this.data.planVersion }
      );
    }
  }

  private countPlanEdit() {
    if (this.data.counters.planEdits >= LIMITS.maxPlanEdits) {
      this.pause(`The team has changed the plan ${this.data.counters.planEdits} times. Review the board and resume to allow more changes.`);
      throw new BoardError('limit', 'The plan-edit limit for this goal is reached; further edits need the user to resume the goal.');
    }
    this.data.counters.planEdits += 1;
  }

  private wipOf(peerId: PeerId): number {
    return this.cards().filter(c => c.owner === peerId && c.state === 'claimed').length;
  }

  /** Refuses input no card can be made from. Called before anything on the board changes. */
  private checkInput(input: CardInput): { title: string; acceptance: string[]; dependsOn: string[] } {
    const acceptance = (input.acceptance || []).map(a => String(a).trim()).filter(Boolean);
    if (!input.title?.trim()) throw new BoardError('invalid', 'A card needs a title');
    if (acceptance.length === 0) {
      throw new BoardError('invalid', 'A card needs at least one acceptance criterion');
    }
    const dependsOn = Array.from(new Set(input.dependsOn || []));
    this.checkDeps(null, dependsOn);
    return { title: input.title.trim(), acceptance, dependsOn };
  }

  private newCard(input: CardInput, createdBy: Card['createdBy'], extra: Partial<Card> = {}): Card {
    const { title, acceptance, dependsOn } = this.checkInput(input);
    const id = extra.id || `c${this.data.counters.nextCard++}`;
    const at = this.now();
    const card: Card = {
      id,
      title,
      description: (input.description || '').trim(),
      acceptance,
      kind: input.kind || 'work',
      state: 'ready',
      fileScope: (input.fileScope && input.fileScope.length > 0 ? input.fileScope : ['*']).map(normalizeScope).map(s => s || '*'),
      dependsOn,
      minTier: input.minTier,
      createdBy,
      delegationChain: [],
      bounces: 0,
      failedBy: [],
      reviewRequested: input.review || undefined,
      thread: [],
      createdAt: at,
      updatedAt: at,
      ...extra
    };
    this.data.cards[id] = card;
    this.data.order.push(id);
    this.setReady(card);
    return card;
  }

  // ---- peers ----------------------------------------------------------------------------

  setPeers(peers: Array<{ id: PeerId; harness: HarnessId; model: string; tier?: Tier }>) {
    const next: Record<PeerId, Peer> = {};
    for (const p of peers) {
      const existing = this.data.peers[p.id];
      next[p.id] = {
        id: p.id,
        harness: p.harness,
        model: p.model,
        tier: p.tier || existing?.tier || 2,
        status: existing?.status || 'active',
        removed: existing?.removed,
        failures: existing?.failures,
        turns: existing?.turns || 0
      };
    }
    this.data.peers = next;
    // Nobody else would ever continue or give back a card whose holder is gone.
    for (const owner of new Set(this.cards().map(c => c.owner))) {
      if (owner && !next[owner]) this.putBack(owner, `@${owner} was taken off the team`);
    }
    this.record('user', 'team_set', { detail: peers.map(p => `${p.id} (${p.harness} · ${p.model})`).join(', ') });
  }

  /** Whether a peer's CLI can run a turn now. The scheduler knows and sets it. */
  canRun: (peer: Peer) => boolean = () => true;

  /** Peers on the team that can also run: their CLI is installed and starts. */
  workingPeers(): Peer[] {
    return this.activePeers().filter(p => this.canRun(p));
  }

  activePeers(): Peer[] {
    return Object.values(this.data.peers).filter(p => p.status === 'active');
  }

  /**
   * Peers whose CLI does not work step away and are let back in later, waiting longer each time.
   * The cause does not matter: a usage limit, a missing login or an outage. Their cards go back
   * to ready; this says nothing about the cards, so they do not bounce.
   */
  sendAway(peerIds: PeerId[], reason: string) {
    const peers = this.activePeers().filter(p => peerIds.includes(p.id));
    const news = peers.filter(p => !p.failures);
    for (const peer of peers) {
      peer.failures = (peer.failures || 0) + 1;
      const wait = Math.min(LIMITS.firstRetryMs * 2 ** (peer.failures - 1), LIMITS.longestRetryMs);
      peer.status = 'removed';
      peer.removed = { reason, at: this.now(), rejoinAt: this.now() + wait };
      this.putBack(peer.id, `@${peer.id} stepped away (${reason})`);
    }
    if (news.length > 0) this.record('board', 'peers_removed', { reason, detail: news.map(p => p.id).join(', ') });
    else if (peers.length > 0) this.record('board', 'retry_failed', { reason, detail: peers.map(p => p.id).join(', ') });
  }

  /** Lets peers that are away try again: those whose wait is over, or all of them. */
  letBackIn(everyone = false) {
    const due = Object.values(this.data.peers).filter(p => p.status === 'removed' && (everyone || (p.removed?.rejoinAt ?? 0) <= this.now()));
    if (due.length === 0) return;
    for (const peer of due) {
      peer.status = 'active';
      peer.removed = undefined;
    }
    this.record('board', 'retrying', { detail: due.map(p => p.id).join(', ') });
  }

  /** The CLI of a peer has shown that it works. */
  works(peerId: PeerId) {
    const peer = this.data.peers[peerId];
    if (!peer?.failures) return;
    peer.failures = undefined;
    peer.status = 'active';
    peer.removed = undefined;
    this.record('board', 'peer_rejoined', { detail: peerId });
  }

  // ---- plan mode ------------------------------------------------------------------------

  /** The user says something about the plan, which starts plan mode if it is not on. */
  discuss(draft?: string) {
    if (this.data.goal.status === 'running' || this.data.goal.status === 'paused') {
      throw new BoardError('bad_state', 'A goal is under way; plan the next one when it is finished.');
    }
    const talk = (this.data.brainstorm ||= { startedAt: this.now(), round: 0, seen: {} });
    talk.round += 1;
    if (draft) this.setPlan('user', draft, []);
    this.record('user', talk.round === 1 ? 'planning_started' : 'planning_continued');
  }

  private setPlan(by: PeerId | 'user', text: string, questions: string[]) {
    const talk = this.data.brainstorm!;
    talk.plan = { revision: (talk.plan?.revision || 0) + 1, by, text, questions, round: talk.round };
  }

  /**
   * True when another planner has answered the user with a draft that leaves nothing open. From
   * then on only an objection may change it, or planners go on polishing each other's words.
   */
  planSettled(peerId: PeerId): boolean {
    const talk = this.data.brainstorm;
    const plan = talk?.plan;
    return !!plan && plan.by !== 'user' && plan.by !== peerId && plan.round === talk!.round && plan.questions.length === 0;
  }

  /** A planner replaces the draft. A task list that cannot be used is refused, so an approved plan always starts. */
  writePlan(peerId: PeerId, text: string, questions: string[], objection = ''): { revision: number; problems: string[] } {
    if (!this.data.brainstorm) throw new BoardError('bad_state', 'No plan is being worked out now.');
    if (this.planSettled(peerId) && !objection.trim()) {
      throw new BoardError('invalid', `@${this.data.brainstorm.plan!.by} finished this draft and leaves nothing open. If it is right, end your turn with the word PASS. If something in it is wrong or missing, say what in \`objection\` and change only that.`);
    }
    if (!text.trim()) throw new BoardError('invalid', 'The plan is empty. Pass the whole plan as Markdown.');
    let spec: SpecTasks | null;
    try {
      spec = parseSpecTasks(text);
    } catch (err: any) {
      throw new BoardError('invalid', `The smith-tasks block cannot be used: ${err.message}`);
    }
    const open = questions.map(q => q.trim()).filter(Boolean);
    const now = this.data.brainstorm.plan;
    // The same draft again is not a new one for the others to read.
    if (now?.text !== text.trim() || now.questions.join('\n') !== open.join('\n')) {
      this.setPlan(peerId, text.trim(), open);
      this.record(peerId, 'plan_written', { reason: objection.trim() || undefined });
    }
    return {
      revision: this.data.brainstorm.plan!.revision,
      problems: spec ? spec.problems || [] : ['It has no smith-tasks block, so the team would have to break it into cards again. Add one unless the plan is not that far yet.']
    };
  }

  /**
   * Records that a planner has had its say, having seen what there was when its turn began.
   * One whose turn failed is not asked again until the user writes.
   */
  spoke(peerId: PeerId, round: number, revision: number, failed = false) {
    const talk = this.data.brainstorm;
    if (!talk) return;
    const before = talk.seen[peerId];
    const own = talk.plan?.by === peerId ? talk.plan.revision : 0;
    talk.seen[peerId] = { round, revision: Math.max(revision, own), looks: failed ? Number.MAX_SAFE_INTEGER : before?.round === round ? before.looks + 1 : 1 };
    this.record(peerId, 'planner_spoke');
  }

  /** Notes that the user has been shown the draft. */
  planAnnounced() {
    const talk = this.data.brainstorm;
    if (!talk?.plan) return;
    talk.announced = talk.plan.revision;
    this.record('board', 'plan_announced');
  }

  endPlanning() {
    if (!this.data.brainstorm) return;
    this.data.brainstorm = undefined;
    this.record('user', 'planning_ended');
  }

  // ---- goal -----------------------------------------------------------------------------

  /** Turns the task list at the end of an approved spec into cards. No agent is involved. */
  startGoal(text: string, specPath: string | undefined, spec: SpecTasks | null, terms?: Required<GoalTerms>) {
    this.data.goal = {
      text,
      specPath,
      status: 'running',
      verifyCommands: spec?.verify || [],
      startedAt: this.now()
    };
    this.data.counters.planEdits = 0;
    this.data.counters.turns = 0;

    if (terms) {
      // Nothing is planned yet: the checks run first, to see where things stand.
      const now = this.now();
      this.data.goal.pursuit = { ...terms, history: [{ n: 0, startedAt: now }], roundsLeft: terms.rounds, msLeft: terms.minutes * 60_000, runningSince: now };
    } else if (spec && spec.tasks.length > 0) {
      // Spec tasks may refer to each other by their own ids; map those to card ids.
      const idMap = new Map<string, string>();
      const created: Card[] = [];
      for (const task of spec.tasks) {
        const card = this.newCard({ ...task, dependsOn: [] }, 'spec');
        if (task.id) idMap.set(task.id, card.id);
        created.push(card);
      }
      spec.tasks.forEach((task, i) => {
        const deps = (task.dependsOn || []).map(d => idMap.get(d) || d).filter(d => this.data.cards[d]);
        created[i].dependsOn = deps;
        this.setReady(created[i]);
      });
    } else {
      this.newCard(
        {
          kind: 'plan',
          title: 'Break this goal into cards',
          description:
            'Read the spec and the repository, then create the work cards with card_create. Give each card acceptance criteria, a file scope that does not overlap other cards, and its dependencies. Submit this card when the board describes the whole goal.',
          acceptance: ['Every part of the goal is covered by a card', 'No two cards that can run at the same time share files'],
          fileScope: ['*']
        },
        'board'
      );
    }
    this.record('user', 'goal_started', { detail: text.slice(0, 200), plan: true });
  }

  pause(reason: string) {
    if (this.data.goal.status !== 'running') return;
    this.data.goal.status = 'paused';
    this.data.goal.pauseReason = reason;
    this.clock(false);
    this.record('board', 'goal_paused', { reason });
  }

  resume() {
    if (this.data.goal.status !== 'paused') return;
    this.data.goal.status = 'running';
    this.data.goal.pauseReason = undefined;
    this.data.counters.planEdits = 0;
    this.data.counters.turns = 0;
    // Time spent paused is not time a ready card waited for an idle peer.
    for (const card of this.cards()) {
      if (card.state === 'ready') card.readySince = this.now();
    }
    const pursuit = this.data.goal.pursuit;
    if (pursuit && (pursuit.roundsLeft <= 0 || pursuit.msLeft <= 0)) {
      pursuit.roundsLeft = pursuit.rounds;
      pursuit.msLeft = pursuit.minutes * 60_000;
    }
    this.clock(!this.data.goal.waitingReason);
    this.record('user', 'goal_resumed');
    // A round that was not checked goes on; after one that was, there is only the next.
    if (pursuit?.history.at(-1)!.checkedAt && this.openCards().length === 0) this.startRound(pursuit);
  }

  // ---- goal mode ------------------------------------------------------------------------

  /** Starts or stops the time a goal in Goal mode may take. */
  private clock(run: boolean) {
    const pursuit = this.data.goal.pursuit;
    if (!pursuit) return;
    const now = this.now();
    if (pursuit.runningSince !== undefined) pursuit.msLeft -= now - pursuit.runningSince;
    pursuit.runningSince = run ? now : undefined;
  }

  private msLeft(pursuit: Pursuit): number {
    return pursuit.msLeft - (pursuit.runningSince === undefined ? 0 : this.now() - pursuit.runningSince);
  }

  /** Pauses a goal whose time is up. With no card open its checks decide first. */
  stopIfOutOfTime() {
    const pursuit = this.data.goal.pursuit;
    if (this.data.goal.status !== 'running' || !pursuit || this.openCards().length === 0 || this.msLeft(pursuit) > 0) return;
    this.pause(`${this.timeUp(pursuit)} Turns already running will finish. ${RESUME_OR_STOP}`);
  }

  private timeUp(pursuit: Pursuit): string {
    return `The ${pursuit.minutes} minutes you gave the goal are used up, in round ${pursuit.history.at(-1)!.n}.`;
  }

  /** True when a round's work is finished and the checks say how the goal stands. */
  checksDue(): boolean {
    return this.data.goal.status === 'running' && !!this.data.goal.pursuit && this.openCards().length === 0;
  }

  checksStarted() {
    this.data.goal.pursuit!.checkingSince = this.now();
    this.record('board', 'checks_started');
  }

  /** The checks said nothing about the work, for example because a command does not exist. */
  checksFailed(reason: string) {
    this.data.goal.pursuit!.checkingSince = undefined;
    if (this.data.goal.status !== 'running') return void this.record('board', 'checks_dropped');
    this.pause(`The checks could not be run: ${reason}`);
  }

  /** Takes what the server found by running the checks on `commit`, and decides how the goal goes on. */
  checksDone(commit: string, results: CheckResult[], protectedChanges: string[]) {
    const pursuit = this.data.goal.pursuit!;
    pursuit.checkingSince = undefined;
    // Paused in the meantime: they run again once the goal is resumed.
    if (this.data.goal.status !== 'running') return void this.record('board', 'checks_dropped');

    pursuit.protectedAt ??= commit;
    if (protectedChanges.length > 0) {
      pursuit.protectedAt = commit;
      this.pause(`Files you protected were changed without a card: ${protectedChanges.join(', ')}. Look at the changes on the branch. Resume accepts them and goes on.`);
      return;
    }

    const round = pursuit.history.at(-1)!;
    const before = pursuit.history.at(-2);
    for (const earlier of pursuit.history) for (const result of earlier.results || []) result.output = undefined;
    round.commit = commit;
    round.results = results;
    const passing = results.filter(r => r.passed).length;
    const open = this.openCards().length > 0;

    if (passing === results.length && !open) {
      round.checkedAt = this.now();
      const untouched = round.n === 0 && this.goalWork().length === 0;
      this.completeGoal(
        'board',
        untouched
          ? 'Every check passes already, so nothing was started. These checks cannot show when the goal is met: add one that fails now, or send the task with Build selected.'
          : `Goal reached in round ${round.n}: ${results.length === 1 ? 'the check passes' : `all ${results.length} checks pass`}.`
      );
      return;
    }

    const failing = results.filter(r => !r.passed).map(r => `\`${r.command}\``).join(', ');
    this.record('board', 'round_checked', {
      detail: `${round.n === 0 ? 'Before any work' : `Round ${round.n}`}: ${passing} of ${results.length} checks pass.${failing ? ` Failing: ${failing}.` : ''}`
    });
    // Work was added while the checks ran; it belongs to this round, which is checked again after it.
    if (open) return;
    round.checkedAt = this.now();

    if (before && before.commit === commit) {
      this.pause(`Round ${round.n} changed nothing on the branch, so the checks would only fail again. Say what the team should try, resume for another attempt, or stop here and keep what is finished.`);
    } else if (pursuit.roundsLeft <= 0) {
      this.pause(`The team has used its ${pursuit.rounds} rounds and ${failing} still fails. ${RESUME_OR_STOP}`);
    } else if (this.msLeft(pursuit) <= 0) {
      this.pause(`${this.timeUp(pursuit)} ${RESUME_OR_STOP}`);
    } else {
      this.startRound(pursuit);
    }
  }

  private nextRound(pursuit: Pursuit): Round {
    const round: Round = { n: pursuit.history.at(-1)!.n + 1, startedAt: this.now() };
    pursuit.history.push(round);
    pursuit.roundsLeft -= 1;
    this.data.counters.planEdits = 0;
    return round;
  }

  /** Whichever peer claims the card decides what is tried next. */
  private startRound(pursuit: Pursuit) {
    const last = pursuit.history.at(-1)!;
    const tried = pursuit.history.filter(r => r.n > 0).map(r => this.describeRound(pursuit, r));
    const round = this.nextRound(pursuit);
    const card = this.newCard(
      {
        kind: 'plan',
        title: `Plan round ${round.n}`,
        description: [
          `The goal is not met yet. Find out why, then create the work cards for the next attempt with card_create. Give each card acceptance criteria, a file scope that does not overlap other cards, and its dependencies. Few cards are better than many: the checks run again after them. Submit this card with a summary of what this round tries and why; later rounds read it.`,
          ...(last.results || []).filter(r => !r.passed).map(r => `\`${r.command}\` ${failure(r)}. The end of its output:\n${r.output || '(nothing)'}`),
          tried.length > 0 ? `Tried so far. Do not repeat what did not help:\n${tried.join('\n')}` : ''
        ].filter(Boolean).join('\n\n'),
        acceptance: ['The cards address the reason the checks fail', 'No two cards that can run at the same time share files'],
        fileScope: ['*']
      },
      'board'
    );
    round.planCardId = card.id;
    this.record('board', 'round_started', { cardId: card.id, detail: `round ${round.n}`, plan: true });
  }

  private describeRound(pursuit: Pursuit, round: Round): string {
    const next = pursuit.history.find(r => r.n === round.n + 1);
    const cards = this.goalWork().filter(c => c.createdAt >= round.startedAt && c.createdAt < (next?.startedAt ?? Infinity) && c.state === 'done');
    const plan = round.request ? `The user asked: ${round.request}` : this.data.cards[round.planCardId || '']?.result?.summary || '(no summary)';
    const results = round.results ? `${round.results.filter(r => r.passed).length} of ${round.results.length} checks passed after it` : 'not checked';
    return `- Round ${round.n}: ${plan}${cards.length > 0 ? ` Done: ${cards.map(c => `${c.id} ${c.title}`).join('; ')}.` : ''} Result: ${results}.`;
  }

  private completeGoal(actor: Actor, detail: string) {
    this.clock(false);
    this.data.goal.status = 'completed';
    this.data.goal.pauseReason = undefined;
    this.data.goal.waitingReason = undefined;
    this.data.goal.waitingForReview = undefined;
    this.data.goal.completedAt = this.now();
    this.record(actor, 'goal_completed', { detail });
  }

  /** The user takes what there is and ends a paused goal. */
  stopGoal() {
    const pursuit = this.data.goal.pursuit;
    if (this.data.goal.status !== 'paused' || !pursuit) throw new BoardError('bad_state', 'Only a paused goal of Goal mode can be stopped. Pause it first.');
    for (const card of this.openCards()) {
      card.state = 'cancelled';
      card.owner = undefined;
      card.updatedAt = this.now();
      this.addNote(card, 'user', 'decision', 'Cancelled: the user stopped the goal.');
    }
    const checked = pursuit.history.filter(r => r.results).at(-1);
    const stand = checked ? ` When last checked, after round ${checked.n}, ${checked.results!.filter(r => r.passed).length} of ${checked.results!.length} checks passed.` : '';
    this.completeGoal('user', `You stopped the goal before it was reached.${stand} The finished work stays on the branch.`);
  }

  /** Notes that the goal is running but cannot move right now, without pausing it. */
  setWaiting(reason: string | undefined, forReview = false) {
    if (this.data.goal.waitingReason === reason) return;
    this.data.goal.waitingReason = reason;
    this.data.goal.waitingForReview = forReview || undefined;
    // Waiting for a login or for the user is not time the team spent on the goal.
    this.clock(!reason && this.data.goal.status === 'running');
    this.record('board', reason ? 'goal_waiting' : 'goal_moving', { reason });
  }

  /** A request the user adds while a goal is under way becomes a card like any other. */
  createByUser(input: CardInput): Card {
    const pursuit = this.data.goal.pursuit;
    if (pursuit?.history.at(-1)!.checkedAt && this.data.goal.status !== 'completed') this.nextRound(pursuit).request = input.title;
    const card = this.newCard({ ...input, kind: 'work' }, 'user');
    this.record('user', 'created', { cardId: card.id, detail: card.title, plan: true });
    return card;
  }

  /** The user may change any open card directly. */
  userEdit(cardId: string, patch: CardPatch) {
    const card = this.card(cardId);
    if (RESOLVED.includes(card.state)) throw new BoardError('bad_state', `${cardId} is ${card.state} and cannot be changed`);
    this.applyChanges(card, this.checkPatch(card, patch));
    // A card escalated because nobody met its tier is released once the user lowers the tier.
    if (card.state === 'needs_user' && 'minTier' in patch && this.activePeers().some(p => !card.minTier || p.tier >= card.minTier)) {
      card.resumeState = undefined;
      this.setReady(card);
    }
    this.addNote(card, 'user', 'decision', `The user changed ${Object.keys(patch).join(', ')}.`);
    this.record('user', 'edited', { cardId, detail: Object.keys(patch).join(', '), plan: true });
  }

  reviewLimits(): ReviewLimits {
    return { ...DEFAULT_REVIEW_LIMITS, ...this.data.limits };
  }

  setReviewLimits(limits: Record<string, unknown>) {
    for (const [key, value] of Object.entries(limits)) {
      if (!Object.hasOwn(DEFAULT_REVIEW_LIMITS, key)) throw new BoardError('invalid', `${key} cannot be changed. Only ${Object.keys(DEFAULT_REVIEW_LIMITS).join(' and ')} can.`);
      if (!Number.isInteger(value) || (value as number) < 1) throw new BoardError('invalid', `${key} must be a whole number of 1 or more`);
    }
    Object.assign(this.data.limits, limits);
    this.record('user', 'limits_set', { detail: Object.keys(limits).join(', ') });
  }

  setReviewMode(mode: ReviewMode) {
    this.data.reviewMode = mode;
    this.record('user', 'review_mode_set', { detail: mode });
  }

  countTurn(peerId: PeerId) {
    this.data.counters.turns += 1;
    const peer = this.data.peers[peerId];
    if (peer) peer.turns += 1;
  }

  // ---- reading --------------------------------------------------------------------------

  /** Why a peer cannot claim a card, or null if it can. */
  claimBlocker(peerId: PeerId, card: Card, opts: { ignoreRule11?: boolean } = {}): string | null {
    const peer = this.data.peers[peerId];
    if (!peer || peer.status !== 'active') return 'you are not on the team right now';
    if (card.state !== 'ready') return `card is ${card.state}`;
    if (!this.depsResolved(card)) return 'its dependencies are not finished';
    if (card.offeredTo && card.offeredTo.peer !== peerId && card.offeredTo.until > this.now()) {
      const offered = this.data.peers[card.offeredTo.peer];
      if (offered?.status === 'active') return `it is on offer to @${card.offeredTo.peer}`;
    }
    if (card.minTier && peer.tier < card.minTier) return `it needs tier ${card.minTier} and you are tier ${peer.tier}`;
    if (this.wipOf(peerId) >= LIMITS.wipPerPeer) return 'you already hold a card; submit, release or block it first';
    if (card.kind === 'review') {
      const target = card.targetId ? this.data.cards[card.targetId] : undefined;
      if (target?.author === peerId) return 'you wrote the work under review';
      const stronger = this.strongerReviewers(peerId, card);
      if (stronger.length > 0) return `it is kept for ${stronger.map(p => `@${p.id}`).join(' or ')}, of at least the author's tier, for a few minutes`;
    }
    if (card.kind === 'work') {
      for (const other of this.cards()) {
        if (other.id === card.id || other.kind !== 'work' || other.state !== 'claimed') continue;
        const clash = scopesOverlap(card.fileScope, other.fileScope);
        if (clash) return `its scope '${clash[0]}' overlaps '${clash[1]}' on ${other.id}, held by @${other.owner}`;
      }
    }
    if (!opts.ignoreRule11 && card.failedBy.includes(peerId)) {
      // Rule 11: give someone else the next attempt if anyone else is free to take it.
      const someoneElse = this.workingPeers().some(
        other => other.id !== peerId && !card.failedBy.includes(other.id) && this.claimBlocker(other.id, card, { ignoreRule11: true }) === null
      );
      if (someoneElse) return 'you already attempted this card and another peer is free to take it';
    }
    return null;
  }

  /**
   * The free peers a review is kept for before this one, whose tier is below the author's. It is
   * a preference: with none free, or after a while, any peer but the author may review.
   */
  strongerReviewers(peerId: PeerId, card: Card): Peer[] {
    const author = card.kind === 'review' ? this.data.peers[this.data.cards[card.targetId || '']?.author || ''] : undefined;
    if (!author || (this.data.peers[peerId]?.tier ?? author.tier) >= author.tier) return [];
    if (card.readySince === undefined || this.now() - card.readySince >= LIMITS.reviewerWaitMs) return [];
    // One that failed this review does not count, or rule 11 would give it the next attempt too.
    return this.workingPeers().filter(
      p => p.tier >= author.tier && !card.failedBy.includes(p.id) && this.claimBlocker(p.id, card, { ignoreRule11: true }) === null
    );
  }

  claimableFor(peerId: PeerId): Card[] {
    return this.cards().filter(c => this.claimBlocker(peerId, c) === null);
  }

  /**
   * Changes when a ready card becomes a different proposition for a peer that left it: it was
   * edited, came back, was offered to someone, or the user commented. Notes by peers do not
   * count, or two peers discussing a card neither takes would keep waking each other.
   */
  offerKey(card: Card): string {
    return JSON.stringify([
      card.title, card.description, card.acceptance, card.fileScope, card.dependsOn, card.minTier,
      card.bounces, card.offeredTo?.peer, card.thread.filter(n => n.author === 'user').length
    ]);
  }

  wakeReason(peerId: PeerId): WakeReason | null {
    const peer = this.data.peers[peerId];
    if (!peer || peer.status !== 'active') return null;
    for (const card of this.cards()) {
      if (card.owner === peerId && card.thread.some(n => n.proposal?.status === 'open')) {
        return { kind: 'proposal', cardId: card.id };
      }
    }
    const held = this.cards().find(c => c.owner === peerId && c.state === 'claimed');
    if (held) return { kind: 'continue', cardId: held.id };
    const claimable = this.claimableFor(peerId);
    // Cards on offer to this peer come first.
    claimable.sort((a, b) => Number(b.offeredTo?.peer === peerId) - Number(a.offeredTo?.peer === peerId));
    return claimable.length > 0 ? { kind: 'claimable', cardIds: claimable.map(c => c.id) } : null;
  }

  openCards(): Card[] {
    return this.cards().filter(c => !RESOLVED.includes(c.state));
  }

  /** One line per card: the compact view each turn's prompt carries. */
  summaryLines(): string[] {
    return this.cards().map(card => {
      if (card.state === 'done') {
        return `${card.id} [done] ${card.title} — ${(card.result?.summary || '').slice(0, 160)}`;
      }
      if (card.state === 'cancelled') return `${card.id} [cancelled] ${card.title}`;
      const parts = [`${card.id} [${card.state}${card.kind !== 'work' ? ` ${card.kind}` : ''}] ${card.title}`];
      if (card.owner) parts.push(`owner @${card.owner}`);
      parts.push(`scope ${card.fileScope.join(', ')}`);
      if (card.dependsOn.length) parts.push(`after ${card.dependsOn.join(', ')}`);
      if (card.minTier) parts.push(`min tier ${card.minTier}`);
      if (card.offeredTo && card.offeredTo.until > this.now()) parts.push(`offered to @${card.offeredTo.peer}`);
      return parts.join(' | ');
    });
  }

  // ---- peer actions ---------------------------------------------------------------------

  claim(peerId: PeerId, cardId: string): Card {
    this.activePeer(peerId);
    const card = this.card(cardId);
    const blocker = this.claimBlocker(peerId, card);
    if (blocker) {
      const code: BoardErrorCode = blocker.includes('overlaps') ? 'scope_conflict' : card.state !== 'ready' ? 'bad_state' : 'not_allowed';
      throw new BoardError(code, `Cannot claim ${cardId}: ${blocker}`);
    }
    card.owner = peerId;
    card.state = 'claimed';
    card.offeredTo = undefined;
    card.readySince = undefined;
    card.updatedAt = this.now();
    this.record(peerId, 'claimed', { cardId });
    return card;
  }

  note(author: PeerId | 'user', cardId: string, text: string): Note {
    if (author !== 'user') this.activePeer(author);
    const card = this.card(cardId);
    if (!text?.trim()) throw new BoardError('invalid', 'A note needs text');
    const note = this.addNote(card, author, 'comment', text.trim());
    this.record(author, 'noted', { cardId });
    return note;
  }

  private ownedClaimed(peerId: PeerId, cardId: string): Card {
    this.activePeer(peerId);
    const card = this.card(cardId);
    if (card.state !== 'claimed') throw new BoardError('bad_state', `${cardId} is ${card.state}, not claimed`);
    if (card.owner !== peerId) throw new BoardError('not_owner', `${cardId} is held by @${card.owner}, not you`);
    return card;
  }

  /** Files changed outside the card's scope. */
  outOfScope(cardId: string, files: string[]): string[] {
    const card = this.card(cardId);
    return files.filter(f => !matchesScope(f, card.fileScope));
  }

  /** In Thorough mode nothing goes in unreviewed unless the user says so. A lone worker has no reviewer to wait for. */
  reviewsAreRequired(): boolean {
    return this.data.reviewMode === 'thorough' && Object.keys(this.data.peers).length > 1;
  }

  private needsReview(card: Card, input: SubmitInput): boolean {
    if (this.data.reviewMode === 'fast') return false;
    if (this.data.reviewMode === 'thorough') return true;
    const diff = input.diff;
    const { reviewLines, reviewFiles } = this.reviewLimits();
    return Boolean(
      card.reviewRequested ||
        input.requestReview ||
        card.bounces > 0 ||
        (diff && (diff.lines > reviewLines || diff.files.length > reviewFiles))
    );
  }

  submit(peerId: PeerId, cardId: string, input: SubmitInput): SubmitOutcome {
    const card = this.ownedClaimed(peerId, cardId);
    const summary = (input.summary || '').trim();
    if (!summary) throw new BoardError('invalid', 'A submit needs a summary of what was done');

    if (card.kind === 'review') {
      throw new BoardError('invalid', 'Use review_verdict to finish a review card');
    }

    if (card.kind === 'work' && input.diff) {
      const stray = this.outOfScope(cardId, input.diff.files);
      if (stray.length > 0) {
        throw new BoardError(
          'out_of_scope',
          `These files are outside ${cardId}'s scope (${card.fileScope.join(', ')}): ${stray.join(', ')}. Undo those changes, or widen the scope with card_edit and submit again.`,
          { files: stray }
        );
      }
    }

    const planned = this.goalWork(this.data.goal.pursuit?.history.at(-1)!.startedAt);
    if (card.kind === 'plan' && !planned.some(c => c.state !== 'cancelled')) {
      throw new BoardError(
        'invalid',
        'There are no work cards yet, so this goal has no plan. Create them with card_create first. If the goal is already met or cannot be planned, use ask_user to tell the user.'
      );
    }

    card.author = peerId;
    this.addNote(card, peerId, 'result', summary);

    if (card.kind === 'plan') {
      this.finish(card, { summary });
      this.record(peerId, 'submitted', { cardId, detail: summary });
      return { outcome: 'done' };
    }

    if (card.kind === 'verify') {
      const passed = input.passed === true;
      this.finish(card, { summary, passed });
      // Work added while verification ran has not been verified; another verify follows it.
      if (passed && this.openCards().length === 0) {
        this.data.goal.status = 'completed';
        this.data.goal.completedAt = this.now();
        this.record(peerId, 'goal_completed', { cardId, detail: summary });
        return { outcome: 'done' };
      }
      if (passed) {
        this.record(peerId, 'verified', { cardId, detail: summary });
        return { outcome: 'done' };
      }
      this.record(peerId, 'verify_failed', { cardId, detail: summary });
      if (this.openCards().length === 0) {
        this.pause(`Verification failed and no follow-up cards were created: ${summary}`);
      }
      return { outcome: 'verify_failed' };
    }

    card.result = { summary };
    card.owner = undefined;
    card.state = 'in_review';
    card.updatedAt = this.now();

    // A review must be done by someone else; with nobody else able to run there is none. In
    // Thorough mode it is asked for all the same, and the work waits for it.
    const wanted = card.kind === 'work' && this.needsReview(card, input);
    if (wanted && !this.reviewsAreRequired() && !this.workingPeers().some(p => p.id !== peerId)) {
      this.addNote(card, 'board', 'decision', NO_REVIEWER);
      if (Object.keys(this.data.peers).length > 1) this.record('board', 'review_waived', { cardId, reason: NO_REVIEWER });
    } else if (wanted) {
      const review = this.newCard(
        {
          kind: 'review',
          title: `Review: ${card.title}`,
          description: `Check the change on ${card.id} against its acceptance criteria and the spec. Read the diff; do not rely on the author's summary.`,
          acceptance: card.acceptance,
          fileScope: card.fileScope
        },
        'board',
        { targetId: card.id }
      );
      this.record(peerId, 'submitted', { cardId, detail: `review ${review.id} created` });
      return { outcome: 'review', reviewCardId: review.id };
    }

    this.record(peerId, 'submitted', { cardId, detail: summary });
    return { outcome: 'merge' };
  }

  /** The work cards of the current goal; the board also keeps those of earlier goals. */
  private goalWork(since = this.data.goal.startedAt ?? 0): Card[] {
    return this.cards().filter(c => c.kind === 'work' && c.createdAt >= since);
  }

  private finish(card: Card, result: Card['result']) {
    card.state = 'done';
    card.owner = undefined;
    card.result = result;
    card.updatedAt = this.now();
    this.unblockDependants();
  }

  /** Called once a card's branch is merged into the session branch (or there was nothing to merge). */
  merged(cardId: string, commit?: string) {
    const card = this.card(cardId);
    if (card.state !== 'in_review') throw new BoardError('bad_state', `${cardId} is ${card.state}, not awaiting merge`);
    this.finish(card, { summary: card.result?.summary || '', commit });
    if (card.kind === 'merge-conflict' && card.targetId) {
      const target = this.data.cards[card.targetId];
      if (target && target.state === 'in_review') {
        this.finish(target, { summary: target.result?.summary || '', commit });
      }
    }
    this.record('board', 'merged', { cardId, detail: commit });
  }

  /** The card's branch did not merge cleanly: a peer has to resolve it. */
  mergeConflicted(cardId: string, files: string[], error?: string): Card {
    const card = this.card(cardId);
    const targetId = card.kind === 'merge-conflict' && card.targetId ? card.targetId : card.id;
    const target = this.card(targetId);
    if (card.kind === 'merge-conflict') {
      // The resolution itself went stale; close it and open a fresh one.
      card.state = 'cancelled';
      card.updatedAt = this.now();
    }
    const where = files.length > 0 ? `conflicted in: ${files.join(', ')}` : `failed without a file conflict${error ? `: ${error.slice(0, 400)}` : ''}`;
    const conflict = this.newCard(
      {
        kind: 'merge-conflict',
        title: `Resolve merge conflict: ${target.title}`,
        description: `Merging ${target.id} into the session branch ${where}. The session branch has been merged into this card's worktree and any conflict markers are in the files. Resolve them so both changes are kept, then submit.`,
        acceptance: ['No conflict markers remain', `The acceptance criteria of ${target.id} still hold`],
        fileScope: files.length > 0 ? files : target.fileScope
      },
      'board',
      { targetId }
    );
    if (card.kind === 'merge-conflict') {
      // Repeated failed resolutions count against one limit instead of starting over each time.
      conflict.bounces = card.bounces;
      conflict.failedBy = card.author ? Array.from(new Set([...card.failedBy, card.author])) : [...card.failedBy];
      this.bounce(conflict, undefined, `The previous resolution (${card.id}) did not merge either.`);
    }
    this.record('board', 'merge_conflict', { cardId: targetId, detail: `${conflict.id}: ${files.join(', ')}` });
    return conflict;
  }

  /** The merge itself could not run (not a conflict): the work goes back to the board. */
  mergeFailed(cardId: string, why: string) {
    const card = this.card(cardId);
    if (card.state !== 'in_review') return;
    this.bounce(card, card.author, `The merge into the session branch failed: ${why.slice(0, 400)}`);
    this.record('board', 'merge_failed', { cardId, reason: why.slice(0, 200) });
  }

  /** Cards that were handed in but have no review or conflict card that would finish them. */
  awaitingMerge(): Card[] {
    const open = this.openCards();
    return open.filter(c => c.state === 'in_review' && !open.some(o => o.targetId === c.id));
  }

  private bounce(card: Card, peerId: PeerId | undefined, why: string) {
    card.bounces += 1;
    if (peerId && !card.failedBy.includes(peerId)) card.failedBy.push(peerId);
    this.addNote(card, 'board', 'decision', why);

    // Peers of one tier keep failing it: require a stronger peer, if the team has one.
    if (card.failedBy.length >= 2) {
      const tiers = card.failedBy.map(id => this.data.peers[id]?.tier || 1);
      const top = Math.max(...tiers) as Tier;
      if (top < 3 && this.activePeers().some(p => p.tier > top) && (card.minTier || 1) <= top) {
        card.minTier = (top + 1) as Tier;
        this.addNote(card, 'board', 'decision', `Raised the minimum tier to ${card.minTier} after repeated attempts at tier ${top}.`);
      }
    }

    if (card.bounces >= LIMITS.maxBounces) {
      card.owner = undefined;
      card.state = 'needs_user';
      card.resumeState = 'ready';
      card.updatedAt = this.now();
      this.addNote(
        card,
        'board',
        'question',
        `This card has come back ${card.bounces} times without being finished. How should the team proceed?`
      );
    } else {
      this.setReady(card);
    }
  }

  release(peerId: PeerId, cardId: string, reason: string) {
    const card = this.ownedClaimed(peerId, cardId);
    if (!reason?.trim()) throw new BoardError('invalid', 'Releasing a card needs a reason');
    this.bounce(card, peerId, `@${peerId} released this card: ${reason.trim()}`);
    this.record(peerId, 'released', { cardId, reason: reason.trim() });
  }

  /** Stops work on a card until other cards are finished. */
  block(peerId: PeerId, cardId: string, reason: string, waitFor: string[]) {
    const card = this.ownedClaimed(peerId, cardId);
    if (!reason?.trim()) throw new BoardError('invalid', 'Blocking a card needs a reason');
    const open = (waitFor || []).filter(id => {
      const dep = this.data.cards[id];
      return dep && !RESOLVED.includes(dep.state);
    });
    if (open.length === 0) {
      throw new BoardError(
        'invalid',
        'A blocked card must wait for at least one open card. Create the card that would unblock it and pass its id in waitFor, or use ask_user if only the user can unblock it.'
      );
    }
    const deps = Array.from(new Set([...card.dependsOn, ...open]));
    this.checkDeps(card.id, deps);
    card.dependsOn = deps;
    card.blocker = { reason: reason.trim(), by: peerId };
    card.owner = undefined;
    card.state = 'blocked';
    card.updatedAt = this.now();
    this.addNote(card, peerId, 'blocker', `${reason.trim()} (waiting for ${open.join(', ')})`);
    this.record(peerId, 'blocked', { cardId, reason: reason.trim(), plan: true });
  }

  create(peerId: PeerId, input: CardInput, reason: string, planVersion?: number): Card {
    this.activePeer(peerId);
    this.checkPlanVersion(planVersion);
    if (input.kind && input.kind !== 'work') throw new BoardError('invalid', 'Peers can only create work cards');
    this.checkInput(input);
    // Cards made while the goal is being broken down are the plan, not changes to it.
    if (!this.cards().some(c => c.kind === 'plan' && !RESOLVED.includes(c.state))) this.countPlanEdit();
    const card = this.newCard({ ...input, kind: 'work' }, peerId);
    if (reason?.trim()) this.addNote(card, peerId, 'decision', `Created: ${reason.trim()}`);
    this.record(peerId, 'created', { cardId: card.id, reason, detail: card.title, plan: true });
    return card;
  }

  split(peerId: PeerId, cardId: string, parts: CardInput[], reason: string, planVersion?: number): Card[] {
    this.activePeer(peerId);
    this.checkPlanVersion(planVersion);
    const card = this.card(cardId);
    if (card.owner && card.owner !== peerId) {
      throw new BoardError('not_owner', `${cardId} is held by @${card.owner}; propose the split with card_edit or a note instead`);
    }
    if (!['ready', 'claimed', 'blocked'].includes(card.state)) {
      throw new BoardError('bad_state', `${cardId} is ${card.state} and cannot be split`);
    }
    if (card.kind !== 'work') throw new BoardError('invalid', 'Only work cards can be split');
    if (!Array.isArray(parts) || parts.length < 2) throw new BoardError('invalid', 'A split needs at least two parts');
    if (!reason?.trim()) throw new BoardError('invalid', 'Splitting a card needs a reason');
    const inputs = parts.map(
      (part): CardInput => ({ ...part, kind: 'work', dependsOn: part.dependsOn ?? card.dependsOn, minTier: part.minTier ?? card.minTier })
    );
    inputs.forEach(input => this.checkInput(input));
    this.countPlanEdit();

    const created = inputs.map(input => this.newCard(input, peerId, { parentId: card.id }));
    // Cards that waited for the original now wait for all of its parts.
    for (const other of this.cards()) {
      if (other.dependsOn.includes(card.id) && !created.includes(other)) {
        other.dependsOn = Array.from(new Set([...other.dependsOn.filter(d => d !== card.id), ...created.map(c => c.id)]));
        if (other.state === 'ready') this.setReady(other);
      }
    }
    card.state = 'cancelled';
    card.owner = undefined;
    card.updatedAt = this.now();
    this.addNote(card, peerId, 'decision', `Split into ${created.map(c => c.id).join(', ')}: ${reason.trim()}`);
    this.record(peerId, 'split', { cardId, reason: reason.trim(), detail: created.map(c => c.id).join(', '), plan: true });
    return created;
  }

  /** Checks a whole patch and returns the fields to set, so that a refused patch changes nothing. */
  private checkPatch(card: Card, patch: CardPatch): Partial<Card> {
    const changes: Partial<Card> = {};
    if (patch.acceptance !== undefined) {
      const acceptance = patch.acceptance.map(a => String(a).trim()).filter(Boolean);
      if (acceptance.length === 0) throw new BoardError('invalid', 'A card needs at least one acceptance criterion');
      changes.acceptance = acceptance;
    }
    if (patch.dependsOn !== undefined) {
      const deps = Array.from(new Set(patch.dependsOn));
      this.checkDeps(card.id, deps);
      changes.dependsOn = deps;
    }
    if (patch.fileScope !== undefined) {
      const scope = patch.fileScope.map(normalizeScope).filter(Boolean);
      if (scope.length === 0) throw new BoardError('invalid', 'A card needs a file scope');
      if (card.state === 'claimed' && card.kind === 'work') {
        for (const other of this.cards()) {
          if (other.id === card.id || other.kind !== 'work' || other.state !== 'claimed') continue;
          const clash = scopesOverlap(scope, other.fileScope);
          if (clash) {
            throw new BoardError('scope_conflict', `Scope '${clash[0]}' overlaps '${clash[1]}' on ${other.id}, held by @${other.owner}`);
          }
        }
      }
      changes.fileScope = scope;
    }
    if (patch.title !== undefined && patch.title.trim()) changes.title = patch.title.trim();
    if (patch.description !== undefined) changes.description = patch.description.trim();
    if (patch.minTier !== undefined) changes.minTier = patch.minTier === null ? undefined : patch.minTier;
    return changes;
  }

  private applyChanges(card: Card, changes: Partial<Card>) {
    Object.assign(card, changes);
    card.updatedAt = this.now();
    if (card.state === 'ready' || card.state === 'blocked') this.setReady(card);
  }

  /**
   * Changes a card. On a card someone else holds the change is stored as a proposal that the
   * owner answers on their next turn.
   */
  edit(peerId: PeerId, cardId: string, patch: CardPatch, reason: string, planVersion?: number): { applied: boolean; proposalId?: string } {
    this.activePeer(peerId);
    this.checkPlanVersion(planVersion);
    const card = this.card(cardId);
    if (RESOLVED.includes(card.state)) throw new BoardError('bad_state', `${cardId} is ${card.state} and cannot be changed`);
    if (!reason?.trim()) throw new BoardError('invalid', 'Changing a card needs a reason');
    if (!patch || Object.keys(patch).length === 0) throw new BoardError('invalid', 'Nothing to change');

    if (card.owner && card.owner !== peerId) {
      const note = this.addNote(card, peerId, 'proposal', reason.trim(), { patch, status: 'open' });
      this.record(peerId, 'proposed', { cardId, reason: reason.trim() });
      return { applied: false, proposalId: note.id };
    }
    const changes = this.checkPatch(card, patch);
    this.countPlanEdit();
    this.applyChanges(card, changes);
    this.addNote(card, peerId, 'decision', `Changed ${Object.keys(patch).join(', ')}: ${reason.trim()}`);
    this.record(peerId, 'edited', { cardId, reason: reason.trim(), detail: Object.keys(patch).join(', '), plan: true });
    return { applied: true };
  }

  answerProposal(peerId: PeerId, cardId: string, proposalId: string, accept: boolean, reason?: string) {
    this.activePeer(peerId);
    const card = this.card(cardId);
    if (card.owner && card.owner !== peerId) throw new BoardError('not_owner', `Only @${card.owner} can answer proposals on ${cardId}`);
    const note = card.thread.find(n => n.id === proposalId && n.proposal);
    if (!note || !note.proposal) throw new BoardError('not_found', `No proposal ${proposalId} on ${cardId}`);
    if (note.proposal.status !== 'open') throw new BoardError('bad_state', `Proposal ${proposalId} is already ${note.proposal.status}`);
    if (accept) {
      const changes = this.checkPatch(card, note.proposal.patch);
      this.countPlanEdit();
      this.applyChanges(card, changes);
    }
    note.proposal.status = accept ? 'accepted' : 'rejected';
    this.addNote(card, peerId, 'decision', `${accept ? 'Accepted' : 'Rejected'} @${note.author}'s proposal${reason ? `: ${reason}` : ''}`);
    this.record(peerId, accept ? 'proposal_accepted' : 'proposal_rejected', { cardId, reason, plan: accept });
  }

  cancel(peerId: PeerId, cardId: string, reason: string, planVersion?: number) {
    this.activePeer(peerId);
    this.checkPlanVersion(planVersion);
    const card = this.card(cardId);
    if (card.owner && card.owner !== peerId) throw new BoardError('not_owner', `${cardId} is held by @${card.owner}`);
    if (RESOLVED.includes(card.state) || card.state === 'in_review') {
      throw new BoardError('bad_state', `${cardId} is ${card.state} and cannot be cancelled`);
    }
    if (card.kind !== 'work' && card.kind !== 'plan') throw new BoardError('invalid', `A ${card.kind} card cannot be cancelled by a peer`);
    if (!reason?.trim()) throw new BoardError('invalid', 'Cancelling a card needs a reason');
    this.countPlanEdit();
    card.state = 'cancelled';
    card.owner = undefined;
    card.updatedAt = this.now();
    this.addNote(card, peerId, 'decision', `Cancelled: ${reason.trim()}`);
    this.unblockDependants();
    this.record(peerId, 'cancelled', { cardId, reason: reason.trim(), plan: true });
  }

  /** Offers a card to a named peer. Nobody else can claim it until the offer lapses. */
  delegate(peerId: PeerId, cardId: string, toPeer: PeerId, reason: string) {
    this.activePeer(peerId);
    const card = this.card(cardId);
    if (card.owner && card.owner !== peerId) throw new BoardError('not_owner', `${cardId} is held by @${card.owner}`);
    if (card.state !== 'ready' && card.state !== 'claimed') throw new BoardError('bad_state', `${cardId} is ${card.state}`);
    if (toPeer === peerId) throw new BoardError('invalid', 'You cannot delegate a card to yourself');
    const target = this.peer(toPeer);
    if (target.status !== 'active') throw new BoardError('not_allowed', `@${toPeer} is not on the team right now`);
    if (card.delegationChain.includes(toPeer)) {
      throw new BoardError('not_allowed', `@${toPeer} already handed this card on; it cannot go back to them`);
    }
    if (card.delegationChain.length >= LIMITS.maxDelegationChain) {
      throw new BoardError('limit', `${cardId} has been handed on ${card.delegationChain.length} times already; do it, split it, or ask the user`);
    }
    if (card.minTier && target.tier < card.minTier) {
      throw new BoardError('not_allowed', `@${toPeer} is tier ${target.tier}; ${cardId} needs tier ${card.minTier}`);
    }
    if (!reason?.trim()) throw new BoardError('invalid', 'Delegating a card needs a reason');
    card.delegationChain.push(peerId);
    this.setReady(card);
    card.offeredTo = { peer: toPeer, until: this.now() + LIMITS.offerMs };
    this.addNote(card, peerId, 'decision', `Offered to @${toPeer}: ${reason.trim()}`);
    this.record(peerId, 'delegated', { cardId, reason: reason.trim(), detail: toPeer });
  }

  reviewVerdict(
    peerId: PeerId,
    reviewCardId: string,
    pass: boolean,
    findings: string
  ): { outcome: 'merge' | 'rejected' | 'stale'; targetId: string } {
    const review = this.ownedClaimed(peerId, reviewCardId);
    if (review.kind !== 'review' || !review.targetId) throw new BoardError('invalid', `${reviewCardId} is not a review card`);
    if (!findings?.trim()) throw new BoardError('invalid', 'A verdict needs findings, even when it passes');
    const target = this.card(review.targetId);
    const text = findings.trim();
    if (target.state !== 'in_review') {
      review.state = 'cancelled';
      review.owner = undefined;
      review.updatedAt = this.now();
      this.addNote(review, 'board', 'decision', `${target.id} is ${target.state} and no longer waiting for this review. Findings: ${text}`);
      this.record(peerId, 'review_stale', { cardId: review.id, detail: target.id });
      return { outcome: 'stale', targetId: target.id };
    }
    this.addNote(review, peerId, 'result', text);
    this.finish(review, { summary: `${pass ? 'Passed' : 'Rejected'}: ${text.length > LIMITS.summaryChars ? `${text.slice(0, LIMITS.summaryChars)}…` : text}`, passed: pass });
    if (pass) {
      this.addNote(target, peerId, 'decision', `Review passed: ${text}`);
      this.record(peerId, 'review_passed', { cardId: target.id });
      return { outcome: 'merge', targetId: target.id };
    }
    this.bounce(target, target.author, `Review by @${peerId} rejected this work: ${text}`);
    this.record(peerId, 'review_rejected', { cardId: target.id, reason: text.slice(0, 300) });
    return { outcome: 'rejected', targetId: target.id };
  }

  /** Sends one question to the user. Used when only the user can decide, including any change to the spec. */
  askUser(peerId: PeerId, cardId: string, question: string) {
    this.activePeer(peerId);
    const card = this.card(cardId);
    if (card.owner && card.owner !== peerId) throw new BoardError('not_owner', `${cardId} is held by @${card.owner}`);
    if (RESOLVED.includes(card.state) || card.state === 'needs_user' || card.state === 'in_review') {
      throw new BoardError('bad_state', `${cardId} is ${card.state}`);
    }
    if (!question?.trim()) throw new BoardError('invalid', 'ask_user needs a question');
    card.resumeState = 'ready';
    card.owner = undefined;
    card.state = 'needs_user';
    card.updatedAt = this.now();
    this.addNote(card, peerId, 'question', question.trim());
    this.record(peerId, 'asked_user', { cardId, detail: question.trim().slice(0, 300) });
  }

  /** Returns the cards of a peer that cannot run right now, without counting it as a failure. */
  standDown(peerId: PeerId, reason: string) {
    if (this.putBack(peerId, `@${peerId} cannot run right now (${reason})`)) {
      this.record('board', 'stood_down', { reason, detail: peerId });
    }
  }

  private putBack(peerId: PeerId, why: string): boolean {
    const held = this.cards().filter(c => c.owner === peerId && c.state === 'claimed');
    for (const card of held) {
      this.addNote(card, 'board', 'decision', `${why}. The work so far is kept on this card's branch; continue from the files already there.`);
      this.setReady(card);
    }
    return held.length > 0;
  }

  /** Reviews that nobody able to run may do. */
  strandedReviews(): Card[] {
    return this.openCards().filter(
      c => c.kind === 'review' && c.state === 'ready' && !this.workingPeers().some(p => p.id !== this.data.cards[c.targetId || '']?.author)
    );
  }

  /**
   * Drops those reviews, so the work under them is merged as in Fast mode instead of waiting
   * without end. The final verification still runs.
   */
  waiveReviews(by: 'board' | 'user' = 'board'): number {
    const stranded = this.strandedReviews();
    const reason = by === 'user' ? 'Not reviewed: the user let it in without a review.' : NO_REVIEWER;
    for (const review of stranded) {
      review.state = 'cancelled';
      review.updatedAt = this.now();
      const target = this.data.cards[review.targetId || ''];
      if (target) this.addNote(target, by, 'decision', reason);
      this.record(by, 'review_waived', { cardId: review.targetId, reason });
    }
    return stranded.length;
  }

  /** Puts a ready card that nobody will take to the user. */
  putToUser(cardId: string, question: string) {
    const card = this.card(cardId);
    if (card.state !== 'ready') return;
    card.state = 'needs_user';
    card.resumeState = 'ready';
    card.updatedAt = this.now();
    this.addNote(card, 'board', 'question', question);
    this.record('board', 'escalated', { detail: cardId });
  }

  answerUser(cardId: string, answer: string) {
    const card = this.card(cardId);
    if (card.state !== 'needs_user') throw new BoardError('bad_state', `${cardId} is not waiting for an answer`);
    if (!answer?.trim()) throw new BoardError('invalid', 'An answer needs text');
    this.addNote(card, 'user', 'answer', answer.trim());
    card.bounces = 0;
    card.failedBy = [];
    card.resumeState = undefined;
    this.setReady(card);
    this.record('user', 'answered', { cardId });
  }

  /** Records where a claimed card is being worked on. */
  setWorkspace(cardId: string, branch: string | undefined, worktreePath: string) {
    const card = this.card(cardId);
    card.branch = branch;
    card.worktreePath = worktreePath;
    card.updatedAt = this.now();
    this.record('board', 'workspace_set', { cardId, detail: branch || worktreePath });
  }

  /**
   * Undoes a claim that could not be set up (for example its worktree could not be created).
   * Setting it up takes a while, so the card may be someone else's by now, who then keeps it.
   */
  unclaim(peerId: PeerId, cardId: string, why: string) {
    const card = this.card(cardId);
    if (card.state !== 'claimed' || card.owner !== peerId) return;
    // Counts as a bounce so a workspace that can never be built ends with the user, not in a loop.
    this.bounce(card, card.owner, why);
    this.record('board', 'unclaimed', { cardId, reason: why });
  }

  /** Forgets a card's workspace once its worktree has been removed. */
  clearWorkspace(cardId: string) {
    const card = this.data.cards[cardId];
    if (!card) return;
    card.worktreePath = undefined;
  }

  // ---- scheduler housekeeping -----------------------------------------------------------

  /** A turn ended in an error after reaching the board, or went silent. */
  turnFailed(peerId: PeerId, message: string) {
    let changed = false;
    for (const card of this.cards()) {
      if (card.owner === peerId && card.state === 'claimed') {
        card.state = 'failed';
        this.bounce(card, peerId, `@${peerId}'s turn failed: ${message.slice(0, 400)}`);
        changed = true;
      }
    }
    if (changed) this.record('board', 'turn_failed', { detail: `${peerId}: ${message.slice(0, 200)}` });
  }

  /**
   * The user cancelled a peer's turn. Its cards wait for the user: back on the board they would be
   * taken up again at once, just as before. This says nothing about the cards, so they do not bounce.
   */
  turnCancelled(peerId: PeerId, turnId: string, cardIds: string[]) {
    for (const cardId of cardIds) {
      const card = this.card(cardId);
      card.owner = undefined;
      card.state = 'needs_user';
      card.resumeState = 'ready';
      card.updatedAt = this.now();
      this.addNote(
        card,
        'board',
        'question',
        `You cancelled @${peerId}'s turn ${turnId} on this card.${card.branch ? " The work so far is kept on the card's branch." : ''} How should the team proceed?`
      );
      this.record('user', 'turn_cancelled', { cardId, detail: `@${peerId}, ${turnId}` });
    }
  }

  /** A peer kept a card through several turns that changed none of its files: it goes back. */
  stalled(peerId: PeerId, cardId: string, turns: number) {
    const card = this.card(cardId);
    if (card.state !== 'claimed' || card.owner !== peerId) return;
    this.bounce(card, peerId, `@${peerId} held this card for ${turns} turns in a row without changing any of its files.`);
    this.record('board', 'stalled', { cardId, detail: `${peerId}: ${turns} turns` });
  }

  /** Ready cards nobody has taken in time, or that no peer on the team may take, go to the user. */
  escalateOrphans(idlePeers: PeerId[], beingTaken: Set<string> = new Set()): string[] {
    const now = this.now();
    const escalated: string[] = [];
    const stranded = new Set(this.strandedReviews());
    for (const card of this.cards()) {
      if (card.state !== 'ready' || beingTaken.has(card.id) || stranded.has(card)) continue;
      const noTier = card.minTier !== undefined && !Object.values(this.data.peers).some(p => p.tier >= card.minTier!);
      const waited = card.readySince !== undefined && now - card.readySince >= LIMITS.readyWaitMs && idlePeers.length > 0;
      if (!noTier && !waited) continue;
      card.state = 'needs_user';
      card.resumeState = 'ready';
      card.updatedAt = now;
      this.addNote(
        card,
        'board',
        'question',
        noTier
          ? `No peer on the team is tier ${card.minTier} or above, so nobody may take this card. Lower its minimum tier, add a stronger worker, or say how to proceed.`
          : 'Nobody on the team has taken this card. How should the team proceed?'
      );
      escalated.push(card.id);
    }
    if (escalated.length > 0) this.record('board', 'escalated', { detail: escalated.join(', ') });
    return escalated;
  }

  /** When every card is finished, the board asks for one final verification. */
  ensureVerifyCard(): Card | null {
    // In Goal mode the server runs the checks itself.
    if (this.data.goal.status !== 'running' || this.data.goal.pursuit) return null;
    const cards = this.cards();
    if (cards.length === 0 || this.openCards().length > 0) return null;
    if (!this.goalWork().some(c => c.state === 'done')) {
      this.pause('Nothing was done for this goal: every card was cancelled. Say what the team should do, and it becomes a card.');
      return null;
    }
    const commands = this.data.goal.verifyCommands;
    const card = this.newCard(
      {
        kind: 'verify',
        title: 'Verify the goal',
        description:
          commands.length > 0
            ? `Run these commands in the session worktree and report each one's exit code: ${commands.map(c => `\`${c}\``).join(', ')}. Then compare the result with the spec's acceptance criteria.`
            : "The spec names no verification commands. Find the project's own test and build commands (package.json, Makefile, README), run them in the session worktree, and report each one's exit code. If the project has none, say so. Then compare the result with the spec.",
        acceptance: ['Every command was actually run and its exit code is reported', 'The result is compared with the spec'],
        fileScope: ['*']
      },
      'board'
    );
    this.record('board', 'verify_created', { cardId: card.id });
    return card;
  }
}

/**
 * Reads the task list a spec ends with: a fenced block tagged `smith-tasks` holding JSON
 * `{ "verify": ["npm test"], "tasks": [{ "id", "title", "description", "acceptance", "fileScope", "dependsOn", "review", "minTier" }] }`.
 */
export function parseSpecTasks(spec: string): SpecTasks | null {
  const match = spec.match(/```smith-tasks\s*\n([\s\S]*?)```/);
  if (!match || !match[1].trim()) return null;
  let parsed: any;
  try {
    parsed = JSON.parse(match[1]);
  } catch (err: any) {
    throw new BoardError('invalid', `it is not valid JSON (${err.message})`);
  }
  const tasks = Array.isArray(parsed) ? parsed : parsed?.tasks;
  if (!Array.isArray(tasks)) throw new BoardError('invalid', 'it has no "tasks" array');
  if (tasks.length === 0) return null;

  const problems: string[] = [];
  const valid = tasks.filter((t, i) => {
    const name = typeof t?.title === 'string' && t.title.trim() ? `"${t.title.trim()}"` : `Task ${i + 1}`;
    if (!name.startsWith('"')) problems.push(`${name} was left out: it has no title.`);
    else if (!Array.isArray(t.acceptance) || !t.acceptance.some((a: unknown) => String(a).trim())) problems.push(`${name} was left out: it has no acceptance criteria.`);
    else return true;
    return false;
  });
  if (valid.length === 0) throw new BoardError('invalid', `none of its tasks can be used. ${problems.join(' ')}`);

  const ids = new Set(valid.filter(t => t.id !== undefined).map(t => String(t.id)));
  for (const t of valid) {
    const unknown = (Array.isArray(t.dependsOn) ? t.dependsOn.map(String) : []).filter((d: string) => !ids.has(d));
    if (unknown.length > 0) problems.push(`"${t.title.trim()}" does not wait for ${unknown.join(', ')}: no usable task has that id.`);
  }

  return {
    verify: Array.isArray(parsed.verify) ? parsed.verify.map(String) : [],
    tasks: valid.map(t => ({
      id: t.id !== undefined ? String(t.id) : undefined,
      title: t.title,
      description: String(t.description || ''),
      acceptance: t.acceptance.map(String),
      fileScope: Array.isArray(t.fileScope) ? t.fileScope.map(String) : undefined,
      dependsOn: Array.isArray(t.dependsOn) ? t.dependsOn.map(String).filter((d: string) => ids.has(d)) : undefined,
      review: t.review === true,
      minTier: [1, 2, 3].includes(t.minTier) ? t.minTier : undefined
    })),
    problems
  };
}
