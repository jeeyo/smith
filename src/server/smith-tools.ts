import { EventEmitter } from 'node:events';
import { z } from 'zod';
import { smithBaseUrl } from './mcp-connections.ts';
import { GOAL_DEFAULTS, GOAL_MOST } from '../shared/board.ts';

/** The UI and MCP clients use the same REST services and validation. */
export const smithEvents = new EventEmitter();
export interface ToolContext {
  sessionId?: string;
  /** The connected program, as the user knows it. */
  caller?: string;
}
const text = z.string().trim().min(1);
const session = { sessionId: text.optional().describe('Session id; defaults to the current session when given in the URL.') };
const worker = z.object({ agentId: z.enum(['claude', 'codex', 'opencode', 'cursor']), model: text, tier: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(), workerId: text.optional().describe('Name of the worker, in lower case, such as claude-1.') }).strict();
const off = z.partialRecord(z.enum(['claude', 'codex', 'opencode', 'cursor']), z.object({ mcpServers: z.array(text).default([]), skills: z.array(text).default([]) }).strict()).describe('Per CLI, the ids from cli_tools_list its workers go without; anything not named stays on.');
const picks = z.partialRecord(z.enum(['claude', 'codex', 'opencode', 'cursor']), z.object({ mcpServers: z.array(text).default([]), skills: z.array(text).default([]) }).strict()).describe('Per CLI, the ids from cli_tools_list the team uses; it goes without any others.');
type Tool = { name: string; description: string; schema: z.ZodType; method?: string; route: (args: any, context: ToolContext) => string; body?: (args: any, context: ToolContext) => unknown };
const id = (args: any, context: ToolContext) => {
  const value = args.sessionId || context.sessionId;
  if (!value) throw new Error('Specify a sessionId or select a session first.');
  return encodeURIComponent(value);
};
const sessionRoute = (suffix = '') => (a: any, c: ToolContext) => `/sessions/${id(a, c)}${suffix}`;
const query = (values: Record<string, any>) => { const q = new URLSearchParams(); for (const [k, v] of Object.entries(values)) if (v !== undefined) q.set(k, String(v)); return q.size ? `?${q}` : ''; };
const task = { taskId: text.describe('From task_assign. It is also the sessionId of the other tools.') };
const mode = z.enum(['build', 'ask']).optional();

const until = z.object({
  checks: z.array(text).min(1).max(GOAL_MOST.checks).describe('Commands that all exit with 0 once the goal is met, one command each, without shell syntax such as && or pipes. They run in order in a clean checkout of the committed work, so begin with the install command if they need one, such as npm ci. At least one must fail now.'),
  protect: z.array(text).optional().describe('Files the team may not change, as paths or patterns such as tests/**. Protect what decides the result.'),
  rounds: z.number().int().min(1).max(GOAL_MOST.rounds).optional().describe(`Defaults to ${GOAL_DEFAULTS.rounds}.`),
  minutes: z.number().int().min(1).max(GOAL_MOST.minutes).optional().describe(`Defaults to ${GOAL_DEFAULTS.minutes}.`)
}).strict();

/** Shown to agents that connect, before they choose a tool. */
export const SMITH_INSTRUCTIONS = `Smith runs teams of coding agents (Claude Code, Codex, OpenCode, Cursor CLI) on this computer. To hand work to one:
1. teams_list shows the saved teams. Reuse one if it fits; otherwise save one with team_save, or give agents to task_assign for a single use. models_list has the exact model ids.
2. task_assign starts the work and returns a taskId at once. Every task gets a Git worktree and branch of its own, so your files are not touched, and uncommitted changes of yours are not seen.
3. task_result with waitSeconds waits for the outcome. Tasks take minutes; call it again while the state is "working". Its \`next\` says what to do in any other state.
4. task_send answers a question of the team or sends a follow-up.
Agents run on the user's own subscriptions, so assign a task only when the user wants a team on it. The remaining tools manage sessions, skills and MCP servers in detail.`;

const definitions: Tool[] = [
  { name: 'task_assign', description: 'Give a task to a team of coding agents: a saved `team` by name, or `agents` for this task only. Returns a taskId at once; get the outcome with task_result. The team knows nothing but this text and the repository as committed on baseBranch, or on branch if given, so state the goal, the constraints and how to tell that it is done. A spec file in the repository can be given by its path. mode "ask" gets an answer, such as a code review, and changes no files. With `until` the team works in rounds until your checks pass, which suits work with a clear test.', schema: z.object({ task: text, repoPath: text.describe('Absolute path of a local Git repository.'), branch: text.optional().describe('An existing branch to continue on, for example to review and fix it. Finished work is committed straight to it. Without it, a new branch is made from baseBranch.'), baseBranch: text.optional().describe('Defaults to the branch checked out there; with branch, it is what that is compared with and defaults to the main branch.'), team: text.optional(), agents: z.array(worker.omit({ workerId: true })).min(1).max(24).optional(), tools: picks.optional(), reviewMode: z.enum(['fast', 'normal', 'thorough']).optional(), mode, until: until.optional(), name: text.optional() }).strict(), method: 'POST', route: () => '/tasks', body: (a, c) => ({ ...a, startedBy: c.caller }) },
  { name: 'task_result', description: 'The state of a task and its result: summaries per card, the branch with the changes, changed files, answers, or the questions the team is waiting on. With waitSeconds it returns as soon as the team stops working, or after that time.', schema: z.object({ ...task, waitSeconds: z.number().min(0).max(40).optional() }).strict(), route: a => `/tasks/${encodeURIComponent(a.taskId)}${query({ wait: a.waitSeconds })}` },
  { name: 'task_send', description: 'Send a message to the team of a task. With cardId it answers that question. Otherwise a finished team takes it as its next goal, a working one as an extra card, a paused one goes on with "resume", and text that opens by tagging workers (@claude-1, or @ALL, @TIER1, @TIER2, @TIER3 for several) goes to those workers. mode "ask" gets an answer and changes no files.', schema: z.object({ ...task, message: text, cardId: text.optional(), mode }).strict(), method: 'POST', route: a => `/tasks/${encodeURIComponent(a.taskId)}/messages`, body: ({ taskId: _, ...a }) => a },
  { name: 'folders_list', description: 'Browse local directories to choose a repository folder. Expands ~. Read only.', schema: z.object({ path: text.optional(), hidden: z.boolean().optional() }).strict(), route: a => `/system/folders${query(a)}` },
  { name: 'branches_list', description: 'List local and remote branches and the current branch for a Git repository, and under existing those a session can continue on. One with openAt is checked out there and must be switched away from first.', schema: z.object({ path: text }).strict(), route: a => `/system/branches${query(a)}` },
  { name: 'models_list', description: 'List discovered model ids and their harness. Use exact model ids when creating workers.', schema: z.object({}).strict(), route: () => '/system/models' },
  { name: 'cli_tools_list', description: "List the MCP servers and skills configured in the user's agent CLIs for a repository. Ask the user which a new session needs and pass the rest as `off`.", schema: z.object({ path: text, agents: z.array(z.enum(['claude', 'codex', 'opencode', 'cursor'])).optional() }).strict(), route: a => `/system/cli-tools${query({ path: a.path, agents: a.agents?.join(',') })}` },
  { name: 'teams_list', description: 'List the saved teams: workers, review mode, and the MCP servers and skills each uses.', schema: z.object({}).strict(), route: () => '/teams' },
  { name: 'team_save', description: 'Save a named team to give tasks to, now and later. Tier 3 is for the strongest models, 1 for the smallest; hard cards go to higher tiers. All workers are peers, and more of them only help with work that can be split.', schema: z.object({ name: text, agents: z.array(worker.omit({ workerId: true }).required({ tier: true })).min(1).max(24), reviewMode: z.enum(['fast', 'normal', 'thorough']).optional(), tools: picks.optional() }).strict(), method: 'POST', route: () => '/teams', body: a => a },
  { name: 'sessions_list', description: 'List Smith sessions and workers.', schema: z.object({}).strict(), route: () => '/sessions' },
  { name: 'session_get', description: 'Get a session, its repository, branch, workers and enabled customizations.', schema: z.object(session).strict(), route: sessionRoute() },
  { name: 'session_create', description: 'Create a session in an existing Git repository, with a worktree of its own: on a new branch from baseBranch, or on an existing one given as branch. Repeat worker entries for multiple workers of the same harness/model. Give agents, or team: the name of a saved team. Omit macroGoal to leave the team idle.', schema: z.object({ name: text, repoPath: text, branch: text.optional().describe('An existing branch to continue on, for example to review and fix it. Finished work is committed straight to it. Without it, a new branch is made from baseBranch.'), baseBranch: text.optional().describe('With branch: what it is compared with. Defaults to the main branch.'), team: text.optional(), agents: z.array(worker).max(24).optional(), reviewMode: z.enum(['fast', 'normal', 'thorough']).optional(), macroGoal: text.optional(), off: off.optional() }).strict(), method: 'POST', route: () => '/sessions', body: (a, c) => ({ ...a, startedBy: c.caller }) },
  { name: 'session_workers_set', description: 'Replace all workers in a session. Repeat entries to create multiple workers of one model.', schema: z.object({ ...session, agents: z.array(worker).max(24) }).strict(), method: 'PUT', route: sessionRoute('/agents'), body: a => ({ agents: a.agents }) },
  { name: 'session_delete', description: 'Delete a session and remove its worktrees. Use only when the user explicitly requests deletion.', schema: z.object(session).strict(), method: 'DELETE', route: sessionRoute() },
  { name: 'goal_send', description: 'Send a coding goal or follow-up to the team in a session. Starts agent work; only use when asked to run a goal. Text that opens by tagging workers, such as @claude-1, or @ALL, @TIER1, @TIER2 or @TIER3 for several, is a message to those workers instead. mode "plan" lets the strongest workers discuss the goal with the user first; "goal" works in rounds until the checks in `until` pass; "ask" gets an answer, such as a review, without starting work.', schema: z.object({ ...session, goal: text, mode: z.enum(['build', 'plan', 'goal', 'ask']).optional(), until: until.optional() }).strict(), method: 'POST', route: sessionRoute('/goal'), body: a => ({ goal: a.goal, mode: a.mode, until: a.until }) },
  { name: 'board_read', description: 'Read the session board, cards and recent turns.', schema: z.object(session).strict(), route: sessionRoute('/board') },
  { name: 'goal_pause', description: 'Pause scheduling new agent turns. Running turns finish.', schema: z.object(session).strict(), method: 'POST', route: sessionRoute('/board/pause') },
  { name: 'goal_resume', description: 'Resume a paused goal.', schema: z.object(session).strict(), method: 'POST', route: sessionRoute('/board/resume') },
  { name: 'goal_stop', description: 'Only when the user asks for it: end a paused goal that works in rounds (mode "goal") before its checks pass. Finished work stays on the branch, open cards are cancelled.', schema: z.object(session).strict(), method: 'POST', route: sessionRoute('/goal/stop') },
  { name: 'turn_cancel', description: 'Only when the user asks for it: end what one worker is doing now. Turn ids are in runningTurns of board_read. The card it worked on keeps its files and waits for card_answer; the worker goes on with other cards.', schema: z.object({ ...session, turnId: text }).strict(), method: 'POST', route: (a, c) => `${sessionRoute('/board/turns')(a, c)}/${encodeURIComponent(a.turnId)}/cancel` },
  { name: 'reviews_waive', description: 'Only when the user asks for it: merge finished work without the review it is waiting for, because no worker can review it now.', schema: z.object(session).strict(), method: 'POST', route: sessionRoute('/board/reviews/waive') },
  { name: 'card_answer', description: 'Answer a question on a blocked board card.', schema: z.object({ ...session, cardId: text, answer: text }).strict(), method: 'POST', route: (a, c) => `${sessionRoute('/board/cards')(a, c)}/${encodeURIComponent(a.cardId)}/answer`, body: a => ({ answer: a.answer }) },
  { name: 'catalog_list', description: 'List the skills and MCP servers added in Smith. Secrets are masked.', schema: z.object({}).strict(), route: () => '/customizations' },
  { name: 'skill_install', description: 'Import a third-party skill from a local directory, SKILL.md path, direct SKILL.md URL, or GitHub/GitLab repository/subfolder URL. Copies scripts/references/assets too. Enables it for the specified/current session; omit sessionId with no current session to install in the catalog only.', schema: z.object({ ...session, source: text }).strict(), method: 'POST', route: () => '/customizations/skills/install', body: (a, c) => ({ source: a.source, sessionId: a.sessionId || c.sessionId }) },
  { name: 'mcp_add', description: 'Register a third-party MCP server: stdio command/args/env or Streamable HTTP url/headers. Set auth=oauth for OAuth discovery with optional oauth clientId/clientSecret/scope. Does not enable or execute it.', schema: z.object({ server: z.object({ id: text, name: text, transport: z.enum(['stdio', 'http']), command: text.optional(), args: z.array(z.string()).optional(), env: z.record(z.string(), z.string()).optional(), url: text.optional(), headers: z.record(z.string(), z.string()).optional(), auth: z.enum(['none', 'oauth']).optional(), oauth: z.object({ clientId: text.optional(), clientSecret: text.optional(), scope: text.optional() }).optional() }).strict() }).strict(), method: 'POST', route: () => '/customizations/mcp', body: a => a.server },
  { name: 'customizations_get', description: 'Get what is off in the CLIs, and the skills, MCP servers and worker targets added in Smith. Secret values are masked.', schema: z.object(session).strict(), route: sessionRoute('/customizations') },
  { name: 'customizations_set', description: 'Replace selected customization lists/maps in a session. Omitted fields keep their values. MCP map values are {enabled,values}; targets map skill:ID/mcp:ID to worker ids (empty = all).', schema: z.object({ ...session, skills: z.array(text).optional(), off: off.optional(), mcpServers: z.record(z.string(), z.object({ enabled: z.boolean(), values: z.record(z.string(), z.string()).optional() })).optional(), targets: z.record(z.string(), z.array(text)).optional() }).strict(), method: 'PUT', route: sessionRoute('/customizations'), body: ({ sessionId: _, ...a }) => a },
  ...(['connection', 'connect', 'test', 'disconnect'] as const).map(action => ({ name: `mcp_${action}`, description: ({ connection: 'Get OAuth connection status without revealing credentials.', connect: 'Start OAuth discovery and PKCE. Return the authorizationUrl to the user to authorize in their browser.', test: 'Connect and list available tools from a registered MCP server.', disconnect: 'Forget the stored OAuth credentials for this server.' })[action], schema: z.object({ ...session, serverId: text }).strict(), method: action === 'connection' ? 'GET' : 'POST', route: (a: any, c: ToolContext) => `/customizations/mcp/${encodeURIComponent(a.serverId)}/${action}${action === 'connection' ? query({ sessionId: a.sessionId || c.sessionId }) : ''}`, body: (a: any, c: ToolContext) => ({ sessionId: a.sessionId || c.sessionId }) })),
  { name: 'worktree_diff', description: 'Read the session worktree diff.', schema: z.object(session).strict(), route: sessionRoute('/worktree/diff') },
  { name: 'worktree_commit', description: 'Commit changes in the session worktree when explicitly requested.', schema: z.object({ ...session, message: text }).strict(), method: 'POST', route: sessionRoute('/worktree/commit'), body: a => ({ message: a.message }) },
  { name: 'worktree_merge', description: 'Merge the session branch into its base branch. Changes the local repository; only use on an explicit merge request.', schema: z.object(session).strict(), method: 'POST', route: sessionRoute('/worktree/merge') },
  { name: 'worktree_branch', description: 'Whether the session branch is merged into its base branch and pushed to its remote, as the local repository knows it.', schema: z.object(session).strict(), route: sessionRoute('/worktree/branch') },
  { name: 'worktree_push', description: 'Push the session branch to its remote, never by force. Publishes the work; only use on an explicit push request.', schema: z.object(session).strict(), method: 'POST', route: sessionRoute('/worktree/push') },
  { name: 'worktree_discard', description: 'Discard uncommitted changes in the session worktree (reset to its last commit and delete untracked files). The worktree, branch and commits stay. Only use on an explicit discard request.', schema: z.object(session).strict(), method: 'POST', route: sessionRoute('/worktree/discard') }
];

/**
 * What a board worker may call. Answering questions, merging, pushing, discarding and changing the team
 * or its goal are the user's decisions; a worker that could make them would bypass the board.
 */
const WORKER_TOOLS = new Set([
  'folders_list', 'branches_list', 'models_list', 'sessions_list', 'session_get', 'board_read',
  'catalog_list', 'customizations_get', 'mcp_connection', 'mcp_test', 'worktree_diff', 'worktree_branch'
]);

export type SmithRole = 'user' | 'worker';
const allowed = (name: string, role: SmithRole) => role === 'user' || WORKER_TOOLS.has(name);

const SMITH_TOOLS = definitions.map(tool => {
  const { $schema: _, ...inputSchema } = z.toJSONSchema(tool.schema, { target: 'draft-7' });
  return { name: tool.name, description: tool.description, inputSchema: inputSchema as { type: 'object'; [key: string]: unknown } };
});

export function smithToolsFor(role: SmithRole) {
  return SMITH_TOOLS.filter(tool => allowed(tool.name, role));
}

export async function callSmithTool(name: string, input: unknown, context: ToolContext = {}, role: SmithRole = 'user') {
  const tool = definitions.find(item => item.name === name);
  if (!tool || !allowed(name, role)) throw new Error(`Unknown Smith tool: ${name}`);
  const args = tool.schema.parse(input || {});
  const method = tool.method || 'GET';
  const response = await fetch(`${smithBaseUrl()}/api/v1${tool.route(args, context)}`, {
    method, headers: { 'Content-Type': 'application/json' },
    body: ['GET', 'DELETE'].includes(method) ? undefined : JSON.stringify(tool.body?.(args, context) || {}),
    signal: AbortSignal.timeout(name === 'worktree_push' ? 130000 : name === 'skill_install' ? 90000 : 45000)
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || `Smith returned HTTP ${response.status}`);
  if (method !== 'GET') {
    const sessionId = name === 'session_create' ? result.id : result.taskId || (args as any).sessionId || context.sessionId;
    smithEvents.emit('changed', { tool: name, sessionId });
  }
  return result;
}
