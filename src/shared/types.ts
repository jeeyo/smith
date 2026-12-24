import type { HarnessId, ReviewMode, Tier } from './board.ts';

/** A harness id ('claude', 'codex', 'opencode', 'cursor') or a peer id such as 'claude-1'. */
export type AgentId = string;

export interface DiscoveredModel {
  id: string;
  name: string;
  agentId: AgentId;
  provider?: string;
  source: 'cli-probe' | 'cache' | 'custom';
  isDefault?: boolean;
  capabilities?: {
    reasoning?: boolean;
    speed?: 'fast' | 'balanced' | 'deep';
  };
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  reasoningTokens: number;
  totalTokens: number;
}

export interface CostBreakdown {
  currency: 'USD';
  totalCostUsd: number;
  formattedTotal: string;
}

export interface AgentMetrics {
  agentId: AgentId;
  model: string;
  usage: TokenUsage;
  cost: CostBreakdown;
  turnCount: number;
  startTime: number;
  lastActiveTime: number;
}

export interface SessionCostSummary {
  sessionId: string;
  currency: 'USD';
  totalCostUsd: number;
  formattedTotal: string;
  totalTokens: number;
  byAgent: Record<string, {
    agentId: AgentId;
    model: string;
    usage: TokenUsage;
    costUsd: number;
    formattedCost: string;
    turnCount: number;
  }>;
  byTask: Array<{
    taskId: string;
    title: string;
    agentId: AgentId;
    costUsd: number;
    formattedCost: string;
  }>;
}

/** A value a server needs before it can start, such as a token or a connection string. */
export interface MCPInput {
  /** Referenced as ${KEY} in the server's args or env. */
  key: string;
  label: string;
  secret?: boolean;
  placeholder?: string;
}

export interface CustomMCPServer {
  /** Letters, digits, "-" and "_" only: it becomes a config key in every CLI. */
  id: string;
  name: string;
  command: string;
  transport?: 'stdio' | 'http';
  url?: string;
  headers?: Record<string, string>;
  auth?: 'none' | 'oauth';
  oauth?: { clientId?: string; clientSecret?: string; scope?: string };
  /** May contain ${WORKDIR} (the directory the worker's turn runs in) and ${KEY} for each input. */
  args: string[];
  env?: Record<string, string>;
  /** In the catalog: unused. In a session: whether the server is switched on. */
  enabled: boolean;
  description?: string;
  inputs?: MCPInput[];
  /** Values for the inputs, stored with the session. */
  values?: Record<string, string>;
}

export interface Skill {
  id: string;
  name: string;
  description: string;
  path?: string;
  source?: string;
  instructions: string;
  enabled: boolean;
}

/** An MCP server or skill configured in one of the user's agent CLIs. */
export interface CliTool {
  /** The name that CLI knows it by. */
  id: string;
  name: string;
  description?: string;
  /** Where it comes from, when that is not the user's own configuration. */
  source?: string;
}

export interface CliTools {
  agentId: HarnessId;
  name: string;
  /** False when a session cannot limit this CLI to some of its tools: its workers use them all. */
  selectable: boolean;
  mcpServers: CliTool[];
  skills: CliTool[];
  /** Why the CLI could not be asked. */
  error?: string;
}

/** What a session's workers go without, per CLI. Anything not named here is on. */
export type CliOff = Partial<Record<HarnessId, { mcpServers: string[]; skills: string[] }>>;

export interface SessionCustomizations {
  /** Servers and skills of the CLIs' own configuration that are off in this session. */
  off?: CliOff;
  /** Added in Smith, on top of what the CLIs bring. */
  skills: string[];
  mcpServers: Record<string, CustomMCPServer>;
  /**
   * Which workers each skill or server added in Smith applies to, keyed "skill:<id>" or
   * "mcp:<id>". A missing or empty list means every worker.
   */
  targets?: Record<string, string[]>;
}

export interface WorktreeInfo {
  path: string;
  branch: string;
  baseBranch: string;
  /** Set when the session continues a branch that was there before: the commit it was at. */
  startCommit?: string;
  isClean: boolean;
  dirtyFiles: string[];
}

export interface SessionAgentConfig {
  /** Peer id on the board, for example "claude-1". Always lower case. */
  workerId?: string;
  /** The harness (agent CLI) this worker runs on. */
  agentId: HarnessId;
  model: string;
  /** How capable the model is, 1 to 3. Cards may require a minimum tier. */
  tier?: Tier;
}

/** What a session's team is doing, or what it is waiting for. */
export type SessionState = 'working' | 'needs_answer' | 'waiting' | 'paused' | 'planning' | 'completed' | 'failed' | 'idle';

/** The user's remark on one line of a diff. */
export interface ReviewComment {
  file: string;
  line: number;
  /** The line as it was before the change, for one that was removed. */
  removed?: boolean;
  /** What the line says. */
  code: string;
  text: string;
  /** The card the change belongs to, when a turn is looked at. */
  cardId?: string;
}

export interface Session {
  id: string;
  name: string;
  repoPath: string;
  macroGoal: string;
  worktree: WorktreeInfo;
  agents: Record<string, { config: SessionAgentConfig }>;
  reviewMode: ReviewMode;
  /** The approved spec the current goal was started from. */
  specPath?: string;
  customizations: SessionCustomizations;
  createdAt: number;
  updatedAt: number;
  /** The program that started it, when that was not the user. */
  startedBy?: string;
  cost?: CostBreakdown;
  /** Worked out for each answer of the API; not stored. */
  state?: SessionState;
}

/** A named team to start sessions with. */
export interface TeamPreset {
  id: string;
  name: string;
  agents: Array<{ agentId: HarnessId; model: string; tier: Tier }>;
  reviewMode: ReviewMode;
  /** The servers and skills of the CLIs the team uses; it goes without any others. */
  tools: Partial<Record<HarnessId, { mcpServers: string[]; skills: string[] }>>;
}

/** The branches of a repository, as the new-session dialog and MCP clients see them. */
export interface BranchList {
  repoPath: string;
  /** Checked out in the repository itself; empty if none is. */
  current: string;
  defaultBranch: string;
  /** Where finished work usually goes, such as `main`; empty if there is no telling. */
  mainBranch: string;
  branches: string[];
  /** Those a session can continue on. `openAt` is the worktree that has the branch checked out, which rules it out for now. */
  existing: Array<{ name: string; openAt?: string }>;
}

export interface SessionCreateInput {
  name: string;
  repoPath: string;
  /** An existing branch to continue on. Without it the session gets a new one, from baseBranch. */
  branch?: string;
  /** What a new branch starts from, or what an existing one is compared with. */
  baseBranch?: string;
  macroGoal?: string;
  /** Id or name of a saved team, for whatever of agents, reviewMode and off is not given. */
  team?: string;
  startedBy?: string;
  agents?: SessionAgentConfig[];
  reviewMode?: ReviewMode;
  /** Servers and skills of the CLIs that this session goes without. */
  off?: CliOff;
  skills?: string[];
  customMcpServers?: CustomMCPServer[];
}

export interface AgentHealthStatus {
  agentId: AgentId;
  name: string;
  installed: boolean;
  binaryPath?: string;
  version?: string;
  status: 'ready' | 'not_installed' | 'error';
  message: string;
  remediation?: string;
  lastCheckedAt: number;
}

export interface WorktreeDiffFile {
  file: string;
  additions: number;
  deletions: number;
  status: 'modified' | 'added' | 'deleted';
  patch?: string;
}

export interface WorktreeDiffSummary {
  branch: string;
  baseBranch: string;
  totalAdditions: number;
  totalDeletions: number;
  changedFilesCount: number;
  files: WorktreeDiffFile[];
  canMergeCleanly: boolean;
  merged?: boolean;
  discarded?: boolean;
}

/** Where a session's branch stands, as Git has it now. */
export interface BranchState {
  /** The local branch a merge goes into. */
  base: string;
  /** The base branch that has all of the work already, also after a squash merge. */
  mergedInto: string | null;
  /** Where a push goes, or null if the repository has no remote to choose. */
  remote: string | null;
  /** The remote has every commit of the branch, as of the last push or fetch. */
  pushed: boolean;
}

/** One changed file between two git trees. */
export interface ChangedFile {
  file: string;
  /** The former name of a renamed file. */
  oldFile?: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  additions: number;
  deletions: number;
}

/** Files that changed between two trees: a whole branch, or one card within one turn. */
export interface ChangeSet {
  cardId?: string;
  from: string;
  to: string;
  files: ChangedFile[];
}

export type ArtifactType = 'image' | 'mermaid' | 'html' | 'other';

export interface MessageArtifact {
  id: string;
  name: string;
  path?: string;
  type: ArtifactType;
  mimeType?: string;
  sizeBytes?: number;
  url?: string;
  content?: string;
  description?: string;
}

/**
 * What the user wants from a message: work on the goal (build), think a goal through first
 * (plan), or an answer such as a review or an explanation (ask).
 */
export type ChatMode = 'build' | 'plan' | 'goal' | 'ask';

/** A text file the user drops into the chat. */
export interface ChatFile {
  name: string;
  text: string;
}

export interface GoalChatMessage {
  id: string;
  sender: 'user' | 'board' | 'agent' | 'system';
  /** What the message is about, so the UI can render it appropriately. */
  kind?: 'goal' | 'info' | 'question' | 'answer' | 'paused' | 'waiting' | 'completed' | 'error' | 'message' | 'reply' | 'plan';
  /** On a user message: the workers it is addressed to. */
  to?: string[];
  /** The worker that wrote a reply, or that a notice about an unanswered message concerns. */
  peer?: string;
  /** The user messages this one settles for `peer`. */
  replyTo?: string[];
  content: string;
  timestamp: number;
  cardId?: string;
  /** On kind 'plan': the draft this message presents. */
  planRevision?: number;
  diffSummary?: WorktreeDiffSummary;
  artifacts?: MessageArtifact[];
}

export interface AppLevelConfig {
  agentBinaries?: Record<string, string>;
  app?: {
    gitPath: string;
    defaultRepoPath: string;
    port: number;
    theme: 'dark' | 'light' | 'system';
  };
  detectedBinaries?: Record<string, string>;
}

/** A shell of the in-app terminal. */
export interface TerminalInfo {
  ptyId: string;
  cwd: string;
  /** The shell. */
  command: string;
  /** False where only plain pipes are available, which full-screen programs cannot use. */
  tty: boolean;
}
