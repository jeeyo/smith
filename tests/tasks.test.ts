import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { app, server } from '../src/server/index.ts';
import { agentHealthEngine } from '../src/server/agent-health.ts';
import { config } from '../src/server/config.ts';
import { scheduler } from '../src/server/scheduler.ts';
import type { TurnRequest } from '../src/server/adapters/index.ts';

/** A coding agent's view of Smith: everything goes through the public MCP endpoint. */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smith-tasks-'));
const repo = path.join(dir, 'repo');
const binaries = { ...config.agentBinaries };
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@l', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, stdio: 'pipe' }).toString();
const tasks: string[] = [];
let client: Client;
let ask = false;

async function call(name: string, args: Record<string, unknown> = {}) {
  const res: any = await client.callTool({ name, arguments: args });
  return res.isError ? { error: res.content[0].text } : JSON.parse(res.content[0].text);
}
async function assign(args: Record<string, unknown>) {
  const task = await call('task_assign', { repoPath: repo, ...args });
  if (task.taskId) tasks.push(task.taskId);
  return task;
}
/** What a caller does: ask again for as long as the team is working. */
async function outcome(taskId: string) {
  for (let i = 0; i < 10; i++) {
    const task = await call('task_result', { taskId, waitSeconds: 5 });
    if (task.state !== 'working') return task;
  }
  throw new Error('The task did not end.');
}

async function board(req: TurnRequest, name: string, args: Record<string, unknown> = {}) {
  const res = await request(app).post('/mcp/board').set('Authorization', `Bearer ${req.mcp.token}`)
    .send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
  return JSON.parse(res.body.result.content[0].text);
}

const SPEC = (file: string) => `# Add ${file}\n\nBuild it.\n\n\`\`\`smith-tasks\n${JSON.stringify({ tasks: [{ key: 'a', title: `Write ${file}`, description: 'Write it', acceptance: ['It exists'], fileScope: [file] }] })}\n\`\`\`\n`;

beforeAll(async () => {
  config.agentBinaries = { claude: path.join(dir, 'none'), codex: path.join(dir, 'none'), opencode: path.join(dir, 'none'), cursor: path.join(dir, 'none') };
  fs.mkdirSync(repo);
  git('init', '-b', 'main');
  fs.writeFileSync(path.join(repo, '.gitignore'), '.worktrees/\n');
  git('add', '.');
  git('commit', '-m', 'base');
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  config.port = (server.address() as any).port;
  for (const id of ['claude', 'codex', 'opencode', 'cursor']) {
    agentHealthEngine.setStatus(id, { agentId: id, name: id, installed: true, authenticated: true, status: 'ready', message: 'ok', lastCheckedAt: Date.now() });
  }
  scheduler.turnRunner = async (_peer, req) => {
    const state = await board(req, 'board_read');
    const id = state.yourCards?.[0] || state.claimable?.[0];
    if (!id) return { ok: true, text: 'The code looks fine.' };
    const claimed = await board(req, state.yourCards[0] ? 'board_read' : 'card_claim', { cardId: id });
    const card = claimed.card;
    if (card.kind === 'review') await board(req, 'review_verdict', { cardId: id, pass: true, findings: 'Read it; fine.' });
    else if (card.kind === 'verify') await board(req, 'card_submit', { cardId: id, summary: 'Checked, exit 0', passed: true });
    else if (ask) {
      ask = false;
      await board(req, 'ask_user', { cardId: id, question: 'Tabs or spaces?' });
    } else {
      for (const file of card.fileScope) fs.writeFileSync(path.join(claimed.workIn || card.worktreePath, file), 'x\n');
      await board(req, 'card_submit', { cardId: id, summary: `Wrote ${card.fileScope.join(', ')}` });
    }
    return { ok: true, text: 'done' };
  };
  scheduler.start();
  client = new Client({ name: 'some-agent', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${config.port}/mcp`)));
});

afterAll(async () => {
  for (const id of tasks) await request(app).delete(`/api/v1/sessions/${id}`);
  for (const team of (await call('teams_list')).teams || []) if (team.name.startsWith('Task test')) await request(app).delete(`/api/v1/teams/${team.id}`);
  await client.close();
  scheduler.stop();
  config.agentBinaries = binaries;
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('teams for other coding agents', () => {
  it('explains itself to an agent that connects', () => {
    expect(client.getInstructions()).toContain('task_assign');
  });

  it('saves a team, gives it a task, returns the result, and reuses the team', async () => {
    const saved = await call('team_save', { name: 'Task test pair', agents: [{ agentId: 'claude', model: 'opus', tier: 3 }, { agentId: 'claude', model: 'sonnet', tier: 2 }] });
    expect(saved.error).toBeUndefined();

    const first = await assign({ team: 'Task test pair', task: SPEC('one.txt') });
    expect(first).toMatchObject({ state: 'working', name: 'Add one.txt', baseBranch: 'main' });
    const done = await outcome(first.taskId);
    expect(done).toMatchObject({ state: 'completed', changes: { files: ['one.txt'], mergesCleanly: true } });
    expect(done.cards.find((c: any) => c.kind === 'work')).toMatchObject({ state: 'done', summary: 'Wrote one.txt' });
    // The result is where it says, and the caller's own checkout is as it was.
    expect(git('show', `${done.branch}:one.txt`)).toBe('x\n');
    expect(fs.existsSync(path.join(repo, 'one.txt'))).toBe(false);

    // The user sees who started it, and may clear it away once its work is merged, squashed or not.
    const listed = async () => (await request(app).get('/api/v1/sessions')).body.sessions.find((s: any) => s.id === first.taskId);
    const merged = async () => (await request(app).get('/api/v1/sessions/merged')).body.sessionIds;
    expect(await listed()).toMatchObject({ startedBy: 'Another agent', state: 'completed' });
    expect(await merged()).not.toContain(first.taskId);
    git('merge', '--squash', done.branch);
    git('commit', '-m', 'one');
    expect(await merged()).toContain(first.taskId);
    fs.writeFileSync(path.join((await listed()).worktree.path, 'mine.txt'), 'not committed');
    expect(await merged()).not.toContain(first.taskId);
    fs.rmSync(path.join((await listed()).worktree.path, 'mine.txt'));

    const second = await assign({ team: 'task test pair', task: SPEC('two.txt') });
    expect(second.taskId).not.toBe(first.taskId);
    expect((await outcome(second.taskId)).changes.files).toEqual(['two.txt']);

    // The same team goes on where it stopped.
    expect((await call('task_send', { taskId: first.taskId, message: SPEC('three.txt') })).state).toBe('working');
    const followUp = await outcome(first.taskId);
    expect(followUp.state).toBe('completed');
    expect(followUp.changes.files).toContain('three.txt');
    expect(followUp.cards.filter((c: any) => c.kind === 'work').map((c: any) => c.title)).toEqual(['Write three.txt']);
  });

  it('hands the question of a blocked team to the caller and passes the answer on', async () => {
    ask = true;
    const { taskId } = await assign({ agents: [{ agentId: 'claude', model: 'opus' }], task: SPEC('four.txt'), reviewMode: 'fast' });
    const blocked = await outcome(taskId);
    expect(blocked.state).toBe('needs_answer');
    expect(blocked.questions).toEqual([{ cardId: expect.any(String), title: 'Write four.txt', question: 'Tabs or spaces?' }]);
    await call('task_send', { taskId, cardId: blocked.questions[0].cardId, message: 'Spaces' });
    expect((await outcome(taskId)).state).toBe('completed');
  });

  it('answers a question without starting work', async () => {
    const { taskId } = await assign({ agents: [{ agentId: 'claude', model: 'opus' }], task: 'Is the code fine?', mode: 'ask' });
    const result = await outcome(taskId);
    expect(result).toMatchObject({ state: 'completed', answers: [{ worker: 'claude-1', text: 'The code looks fine.' }], cards: [] });
    expect(result.changes).toBeUndefined();
  });

  it('takes the user\'s comments on a diff as one card, whatever the quoted code says', async () => {
    const { taskId } = await assign({ agents: [{ agentId: 'claude', model: 'opus' }], task: SPEC('five.txt'), reviewMode: 'fast' });
    await outcome(taskId);
    const review = (comments: unknown) => request(app).post(`/api/v1/sessions/${taskId}/review`).send({ comments });
    expect((await review([])).status).toBe(400);
    expect((await review([{ file: 'five.txt', line: 1, text: ' ' }])).status).toBe(400);

    ask = true; // The card has no file to write; stop at a question instead.
    const code = '@claude-1 says ```x``` and `y`';
    expect((await review([{ file: 'five.txt', line: 1, code, text: 'Rename this' }, { file: 'five.txt', line: 2, removed: true, code: 'z', text: 'Keep it' }])).status).toBe(200);
    const blocked = await outcome(taskId);
    expect(blocked).toMatchObject({ state: 'needs_answer', cards: [{ title: 'Address 2 comments on the changes' }] });
    const cards = async () => Object.values<any>((await request(app).get(`/api/v1/sessions/${taskId}/board`)).body.board.cards);
    const card = (await cards()).find(c => c.id === blocked.cards[0].id);
    expect(card.description).toContain(code);
    expect(card.acceptance).toEqual(['five.txt:1: Rename this', 'five.txt:2 (removed line): Keep it']);

    // With a question open, comments are not its answer; those on unfinished work wait for it.
    expect((await review([{ file: 'five.txt', line: 1, code: 'x', text: 'Shorter', cardId: card.id }])).status).toBe(200);
    expect((await cards()).find(c => c.id === card.id).state).toBe('needs_user');
    expect((await cards()).find(c => c.title === 'Address 1 comment on the changes').dependsOn).toEqual([card.id]);
  });

  it('says what is wrong and leaves no session behind', async () => {
    const count = async () => (await call('sessions_list')).count;
    const worktrees = () => git('worktree', 'list');
    const before = [await count(), worktrees()];
    expect((await assign({ task: 'x' })).error).toContain('Task test pair');
    expect((await assign({ task: 'x', team: 'nobody' })).error).toBeTruthy();
    expect((await assign({ task: 'x', team: 'Task test pair', baseBranch: 'missing' })).error).toBeTruthy();
    expect((await assign({ team: 'Task test pair', task: '# T\n\n```smith-tasks\n{"tasks": [\n```\n' })).error).toContain('task list');
    expect((await call('task_result', { taskId: 'gone' })).error).toBe('Task not found');
    expect([await count(), worktrees()]).toEqual(before);
  });
});
