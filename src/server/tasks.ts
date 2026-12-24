import { Router } from 'express';
import { boardStore } from './board-store.ts';
import { listCliTools } from './cli-tools.ts';
import { isHarness } from './adapters/index.ts';
import { scheduler } from './scheduler.ts';
import { sessionChat } from './session-chat.ts';
import { getSession } from './session-store.ts';
import { conversation, stateOf } from './session-state.ts';
import { readTerms } from './checks.ts';
import { answerCard, handleUserInput, startGoal } from './team.ts';
import { teamPresets } from './team-presets.ts';
import { createSession, removeSession } from './routes/sessions.router.ts';
import { worktreeManager } from './worktree-manager.ts';
import { offExcept } from '../shared/team-presets.ts';
import type { ChatMode, Session, SessionAgentConfig, SessionState, TeamPreset } from '../shared/types.ts';
import type { GoalTerms, ReviewMode } from '../shared/board.ts';

/**
 * Work handed to a team by another program, usually a coding agent over MCP. A task is a session
 * of its own, so the user can follow it in the app like any other; its id is the session's.
 */

/** Below the limits of MCP clients, which give up on a call after about a minute. */
const MAX_WAIT_MS = 40_000;
const LOOK_AGAIN_MS = 300;

export interface TaskInput {
  task: string;
  repoPath: string;
  /** An existing branch to continue on, instead of a new one from baseBranch. */
  branch?: string;
  baseBranch?: string;
  /** Id or name of a saved team. */
  team?: string;
  /** A team for this task only. */
  agents?: SessionAgentConfig[];
  tools?: TeamPreset['tools'];
  reviewMode?: ReviewMode;
  mode?: Exclude<ChatMode, 'plan' | 'goal'>;
  /** Works in rounds until these checks pass, as Goal mode does. */
  until?: GoalTerms;
  name?: string;
  /** The program that asks. */
  startedBy?: string;
}

const isText = (value: unknown): value is string => typeof value === 'string' && !!value.trim();

export async function assignTask(input: TaskInput): Promise<Session> {
  if (!isText(input?.task)) throw new Error('Say in `task` what the team should do.');
  if (!input.team && !input.agents?.length) {
    const names = teamPresets.list().map(t => t.name);
    throw new Error(`Name a saved team or give agents. ${names.length > 0 ? `Saved teams: ${names.join(', ')}.` : 'No team is saved yet.'}`);
  }
  if (input.mode && !['build', 'ask'].includes(input.mode)) throw new Error('mode must be build or ask.');
  if (input.until && input.mode === 'ask') throw new Error('until is for work, not for a question.');
  const terms = input.until ? readTerms(input.until) : undefined;
  const task = input.task.trim();
  const title = task.split('\n').map(l => l.replace(/^#+\s*/, '').trim()).find(Boolean)!;
  // A team for one task brings along only what is named for it, like a saved one.
  const off = input.team ? undefined : offExcept(input.tools || {}, await listCliTools(Array.from(new Set(input.agents!.map(a => a?.agentId))).filter(isHarness), input.repoPath));
  const session = await createSession({
    name: isText(input.name) ? input.name : title.length > 50 ? `${title.slice(0, 49)}…` : title,
    repoPath: input.repoPath,
    branch: input.branch,
    baseBranch: input.baseBranch,
    team: input.team,
    agents: input.agents,
    reviewMode: input.reviewMode,
    startedBy: isText(input.startedBy) ? input.startedBy : 'Another program',
    off
  });
  try {
    if (Object.keys(session.agents).length === 0) throw new Error('None of the agents can be used. Each needs an agentId (claude, codex, opencode or cursor) and a model.');
    if (input.mode === 'ask') {
      send(session, task, 'ask');
    } else {
      if (!terms) sessionChat.post(session.id, { sender: 'user', kind: 'goal', content: task });
      const started = terms ? handleUserInput(session, task, 'goal', undefined, terms) : startGoal(session, task);
      if (started.kind === 'error') throw new Error(started.content);
    }
  } catch (err) {
    // Nothing has run; an empty session would only be in the way.
    await removeSession(session);
    throw err;
  }
  return session;
}

/** Passes on a message as if the user had typed it. */
function send(session: Session, text: string, mode?: ChatMode) {
  const message = handleUserInput(session, text, mode);
  if (message.kind === 'error') throw new Error(message.content);
  return message;
}

const NEXT: Record<SessionState, string> = {
  working: 'Still working. Call task_result again with waitSeconds.',
  needs_answer: 'The team cannot go on without an answer. Answer with task_send and the cardId; ask your user if you do not know.',
  waiting: 'Nobody can work now, for the given reason. It goes on by itself once that is over; tell your user.',
  paused: 'Stopped for the given reason. Send "resume" with task_send to go on.',
  planning: 'The user is working out a plan with the team in Smith. Nothing is built until they approve it.',
  completed: 'Finished. Changes, if any, are committed on `branch` in the same repository; nothing is merged into `baseBranch`. Review and merge them with Git, or send a follow-up with task_send.',
  failed: 'No worker could answer. See the answers for why.',
  idle: 'Nothing has been asked of this team yet. Use task_send.'
};

export async function taskResult(session: Session) {
  const { data } = boardStore.get(session.id);
  const state = stateOf(session);
  const { answers } = conversation(session);
  const since = data.goal.startedAt ?? 0;
  const cards = data.order.map(id => data.cards[id]).filter(c => c && c.createdAt >= since && c.state !== 'cancelled');
  const reason = data.goal.pauseReason || data.goal.waitingReason;
  const checked = data.goal.pursuit?.history.filter(r => r.results).at(-1);
  const diff = data.goal.status === 'idle' ? undefined : await worktreeManager.getDiffSummary(session.worktree.path, session.worktree.branch, session.worktree.baseBranch);
  return {
    taskId: session.id,
    name: session.name,
    state,
    next: NEXT[state],
    ...((state === 'waiting' || state === 'paused') && reason ? { reason } : {}),
    ...(state === 'needs_answer'
      ? { questions: cards.filter(c => c.state === 'needs_user').map(c => ({ cardId: c.id, title: c.title, question: c.thread.filter(n => n.kind === 'question').at(-1)?.text || 'How should the team proceed?' })) }
      : {}),
    ...(answers.length > 0 ? { answers } : {}),
    ...(checked ? { round: checked.n, checks: checked.results!.map(r => ({ command: r.command, passed: r.passed, ...(r.passed ? {} : { output: r.output }) })) } : {}),
    team: Object.values(data.peers).map(p => ({ id: p.id, model: p.model, tier: p.tier, ...(p.status === 'removed' ? { away: p.removed?.reason || 'its CLI failed' } : {}) })),
    running: scheduler.runningTurns(session.id).map(t => ({ worker: t.peer, cardId: t.cardId, doing: t.activity?.text, seconds: Math.round((Date.now() - t.startedAt) / 1000) })),
    cards: cards.map(c => ({ id: c.id, kind: c.kind, title: c.title, state: c.state, ...(c.result?.summary ? { summary: c.result.summary } : {}) })),
    repoPath: session.repoPath,
    branch: session.worktree.branch,
    baseBranch: session.worktree.baseBranch,
    ...(diff
      ? { changes: { additions: diff.totalAdditions, deletions: diff.totalDeletions, files: diff.files.map(f => f.file), mergesCleanly: diff.canMergeCleanly } }
      : {})
  };
}

export const tasksRouter = Router();

tasksRouter.post('/tasks', async (req, res) => {
  try { res.status(201).json(await taskResult(await assignTask(req.body))); }
  catch (err: any) { res.status(400).json({ error: err.message }); }
});

/** `wait` holds the answer for up to that many seconds while the team is working. */
tasksRouter.get('/tasks/:id', async (req, res) => {
  const session = getSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Task not found' });
  const until = Date.now() + Math.min((Number(req.query.wait) || 0) * 1000, MAX_WAIT_MS);
  while (Date.now() < until && !res.destroyed && getSession(session.id) && stateOf(session) === 'working') {
    await new Promise(resolve => setTimeout(resolve, LOOK_AGAIN_MS));
  }
  if (res.destroyed) return;
  if (!getSession(session.id)) return res.status(404).json({ error: 'The task was deleted.' });
  res.json(await taskResult(session));
});

tasksRouter.post('/tasks/:id/messages', async (req, res) => {
  const session = getSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Task not found' });
  const { message, cardId, mode } = req.body || {};
  if (!isText(message)) return res.status(400).json({ error: 'message is required' });
  if (mode && !['build', 'ask'].includes(mode)) return res.status(400).json({ error: 'mode must be build or ask.' });
  try {
    const reply = cardId ? answerCard(session, String(cardId), message) : send(session, message, mode);
    res.json({ ...(reply.sender === 'board' ? { reply: reply.content } : {}), ...(await taskResult(session)) });
  } catch (err: any) { res.status(400).json({ error: err.message }); }
});
