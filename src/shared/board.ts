/**
 * Peer Board types: the shared kanban a leaderless team of agents plans and works on.
 * See docs/designs/peer-board.md.
 */

export type PeerId = string;
export type HarnessId = 'claude' | 'codex' | 'opencode' | 'cursor';
/** The user sets it; Smith does not guess it from a model's name. */
export const DEFAULT_TIER: Tier = 2;
export type Tier = 1 | 2 | 3;

export type CardKind = 'plan' | 'work' | 'review' | 'verify' | 'merge-conflict';

export type CardState =
  | 'ready'
  | 'claimed'
  | 'in_review'
  | 'done'
  | 'blocked'
  | 'failed'
  | 'cancelled'
  | 'needs_user';

export type ReviewMode = 'fast' | 'normal' | 'thorough';

export type NoteKind = 'comment' | 'proposal' | 'decision' | 'blocker' | 'result' | 'question' | 'answer';

/** A change to a card that its owner must accept before it applies. */
export interface CardPatch {
  title?: string;
  description?: string;
  acceptance?: string[];
  fileScope?: string[];
  dependsOn?: string[];
  minTier?: Tier | null;
}

export interface Note {
  id: string;
  author: PeerId | 'board' | 'user';
  at: number;
  kind: NoteKind;
  text: string;
  /** Present on kind 'proposal'. */
  proposal?: { patch: CardPatch; status: 'open' | 'accepted' | 'rejected' };
}

export interface Card {
  id: string;
  title: string;
  description: string;
  acceptance: string[];
  kind: CardKind;
  state: CardState;
  owner?: PeerId;
  fileScope: string[];
  dependsOn: string[];
  minTier?: Tier;
  parentId?: string;
  createdBy: PeerId | 'spec' | 'board' | 'user';
  delegationChain: PeerId[];
  /** Set while a card is on offer to one peer; others cannot claim it until the offer lapses. */
  offeredTo?: { peer: PeerId; until: number };
  bounces: number;
  /** Peers that failed this card or had it rejected in review (rule 11). */
  failedBy: PeerId[];
  /** Peer that did the work, kept after submit so a reviewer is never the author. */
  author?: PeerId;
  /** For review cards: the work card under review. For merge-conflict cards: the card being merged. */
  targetId?: string;
  /** The spec or a peer asked for this card to be reviewed regardless of size. */
  reviewRequested?: boolean;
  branch?: string;
  worktreePath?: string;
  /** What the card was waiting for when it was blocked. */
  blocker?: { reason: string; by: PeerId | 'board' };
  /** State to return to once the user answers a needs_user question. */
  resumeState?: CardState;
  readySince?: number;
  result?: { commit?: string; summary: string; passed?: boolean };
  thread: Note[];
  createdAt: number;
  updatedAt: number;
}

export type PeerStatus = 'active' | 'removed';

export interface Peer {
  id: PeerId;
  harness: HarnessId;
  model: string;
  tier: Tier;
  status: PeerStatus;
  /** Set while its CLI does not work; it is let back in at `rejoinAt` to try again. */
  removed?: { reason: string; at: number; rejoinAt?: number };
  /** Times in a row its CLI failed before reaching the board. */
  failures?: number;
  turns: number;
}

/** Guards of the board. They stop loops a worker cannot notice itself, so they are not settings. */
export const LIMITS = {
  /** Cards a peer may hold at once. */
  wipPerPeer: 1,
  /** Times a card may come back unfinished before the user is asked. */
  maxBounces: 3,
  maxDelegationChain: 2,
  /** Changes to a plan before the user is asked. Making the first plan does not count. */
  maxPlanEdits: 40,
  /** A worker whose CLI fails tries again after this long, then twice as long, up to the longest. */
  firstRetryMs: 60_000,
  longestRetryMs: 30 * 60_000,
  readyWaitMs: 30 * 60_000,
  offerMs: 10 * 60_000,
  /** How long a review is kept for a free worker of at least the author's tier. */
  reviewerWaitMs: 5 * 60_000,
  /** A check of a goal that runs longer than this has failed. */
  checkMs: 30 * 60_000,
  /** How much of the end of a check's output is kept. */
  checkOutputChars: 3000,
  /** The longest texts a peer may write. Longer ones are refused, so nothing is lost unnoticed. */
  summaryChars: 600,
  noteChars: 2000
} as const;

/** In Normal mode, a card that changes more than this is reviewed. */
export interface ReviewLimits {
  reviewLines: number;
  reviewFiles: number;
}

export const DEFAULT_REVIEW_LIMITS: ReviewLimits = { reviewLines: 150, reviewFiles: 5 };

export type GoalStatus = 'idle' | 'running' | 'paused' | 'completed';

export interface GoalState {
  text: string;
  specPath?: string;
  status: GoalStatus;
  /** Why the goal is paused, shown to the user. */
  pauseReason?: string;
  /** Set while the goal is running but nobody can work (for example every worker is out of usage). */
  waitingReason?: string;
  /** Set with it when finished work waits for a review nobody can do; the user may let it in without. */
  waitingForReview?: boolean;
  verifyCommands: string[];
  /** Goal mode: the team works in rounds until these checks pass. */
  pursuit?: Pursuit;
  startedAt?: number;
  completedAt?: number;
}

/** What the user sets when they start a goal in Goal mode. */
export interface GoalTerms {
  /** Commands that all exit with 0 once the goal is met. */
  checks: string[];
  /** Files no card may change, as scope patterns. */
  protect?: string[];
  rounds?: number;
  minutes?: number;
}

export const GOAL_DEFAULTS = { rounds: 10, minutes: 120 } as const;
export const GOAL_MOST = { checks: 10, rounds: 50, minutes: 24 * 60 } as const;

export interface CheckResult {
  command: string;
  passed: boolean;
  /** Absent if it could not be started or was stopped for taking too long. */
  exitCode?: number;
  seconds: number;
  /** The end of what it printed. Kept for the latest round only. */
  output?: string;
}

export interface Round {
  /** 0 is the check before any work. */
  n: number;
  startedAt: number;
  /** The card that plans it. Absent for round 0 and for a round the user began with a request. */
  planCardId?: string;
  request?: string;
  checkedAt?: number;
  /** The commit that was checked. */
  commit?: string;
  results?: CheckResult[];
}

export interface Pursuit extends Required<GoalTerms> {
  history: Round[];
  /** What is left before the user is asked. Resuming after either ran out gives both anew. */
  roundsLeft: number;
  msLeft: number;
  /** Since when `msLeft` is running down. Absent while the goal is paused or nobody can work. */
  runningSince?: number;
  checkingSince?: number;
  /** Protected files are compared with this commit. */
  protectedAt?: string;
}

/** A plan being worked out between the user and the strongest workers, before a goal starts. */
export interface Brainstorm {
  startedAt: number;
  /** Counts the user's messages; each one gives every planner the word again. */
  round: number;
  /** What each planner had seen when it last spoke, and how often it spoke in that round. */
  seen: Record<PeerId, { round: number; revision: number; looks: number }>;
  plan?: DraftPlan;
  /** The draft last shown to the user. */
  announced?: number;
}

export interface DraftPlan {
  revision: number;
  by: PeerId | 'user';
  /** The whole plan as Markdown, in the form of a spec. */
  text: string;
  /** What only the user can decide before the plan is clear. */
  questions: string[];
  /** The user message it was written for (Brainstorm.round). */
  round?: number;
}

export interface BoardLogEntry {
  version: number;
  at: number;
  actor: PeerId | 'board' | 'user' | 'spec';
  action: string;
  cardId?: string;
  reason?: string;
  detail?: string;
}

export interface BoardData {
  sessionId: string;
  /** Increases on every accepted change. */
  version: number;
  /** Increases only when the plan itself changes (cards added, split, edited, cancelled). */
  planVersion: number;
  cards: Record<string, Card>;
  order: string[];
  peers: Record<PeerId, Peer>;
  reviewMode: ReviewMode;
  /** Only what was changed for this session, so new defaults reach the others. */
  limits: Partial<ReviewLimits>;
  goal: GoalState;
  brainstorm?: Brainstorm;
  counters: { nextCard: number; nextNote: number; planEdits: number; turns: number };
}

/** Input for a new card, from the spec or a peer. */
export interface CardInput {
  title: string;
  description: string;
  acceptance: string[];
  fileScope?: string[];
  dependsOn?: string[];
  minTier?: Tier;
  kind?: CardKind;
  review?: boolean;
}

/** The task list a spec ends with. */
export interface SpecTasks {
  verify?: string[];
  tasks: Array<CardInput & { id?: string }>;
  /** What in the task list could not be used, for the user. */
  problems?: string[];
}

export interface DiffStat {
  files: string[];
  lines: number;
}

export interface TurnActivity {
  text?: string;
  at: number;
  /** The CLI reports that it cannot get on, for example that the model does not answer. */
  problem?: boolean;
}

/** What a turn did to one card's files, as two git trees that can be compared. */
export interface TurnChange {
  cardId: string;
  from: string;
  to: string;
}

/** A running or finished agent turn, shown in the UI. */
export interface TurnRecord {
  id: string;
  sessionId: string;
  peer: PeerId;
  harness: HarnessId;
  model: string;
  reason: string;
  cardId?: string;
  startedAt: number;
  endedAt?: number;
  outcome?: 'ok' | 'failed' | 'timeout' | 'cancelled';
  summary?: string;
  /** While it runs: the last thing its CLI reported, and when it last gave a sign of life. */
  activity?: TurnActivity;
  /** Set once the turn has ended, when it changed files. */
  changes?: TurnChange[];
}
