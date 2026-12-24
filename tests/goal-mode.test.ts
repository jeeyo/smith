import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, server } from '../src/server/index.ts';
import { agentHealthEngine } from '../src/server/agent-health.ts';
import { Board, emptyBoard } from '../src/server/board.ts';
import { boardStore } from '../src/server/board-store.ts';
import { readTerms, splitCommand } from '../src/server/checks.ts';
import { scheduler } from '../src/server/scheduler.ts';
import { sessionChat } from '../src/server/session-chat.ts';
import { TurnRequest } from '../src/server/adapters/index.ts';
import { CheckResult } from '../src/shared/board.ts';

/** Goal mode with real repositories and real commands; only the agents are scripted. */

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'smith-goal-'));
const TWO = [{ agentId: 'claude', model: 'opus' }, { agentId: 'claude', model: 'sonnet' }];
/** Passes once answer.txt holds 42, and prints what it holds. */
const CHECK = `import fs from 'node:fs';\nconst a = fs.readFileSync('answer.txt', 'utf8').trim();\nconsole.log('the answer is', a);\nprocess.exit(a === '42' ? 0 : 3);\n`;

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@local', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'pipe' }).toString().trim();

let count = 0;
const created: string[] = [];
function makeRepo(answer = '0'): string {
  const repo = path.join(scratch, `repo-${++count}`);
  fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'answer.txt'), answer);
  fs.writeFileSync(path.join(repo, 'check.mjs'), CHECK);
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'base');
  return repo;
}

type Tool = (name: string, args?: Record<string, unknown>) => Promise<any>;
async function call(req: TurnRequest, name: string, args: Record<string, unknown> = {}) {
  const res = await request(app).post('/mcp/board').set('Authorization', `Bearer ${req.mcp.token}`).send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
  return { ...JSON.parse(res.body.result.content[0].text), isError: res.body.result.isError };
}

const prompts: string[] = [];
let turns = 0;
/** Plans one card per round and does it with `work`, which is given the round's number. */
function team(work: (dir: string, round: number, t: Tool, cardId: string) => Promise<void> | void) {
  let round = 0;
  prompts.length = turns = 0;
  scheduler.turnRunner = async (_peer, req) => {
    turns++;
    const t: Tool = (name, args) => call(req, name, args);
    const board = await t('board_read');
    const id = board.yourCards[0] || board.claimable[0];
    if (!id) return { ok: true, text: '' };
    const claimed = await t('card_claim', { cardId: id });
    if (claimed.isError) return { ok: true, text: '' };
    if (claimed.card.kind === 'plan') {
      round++;
      prompts.push(req.prompt);
      const { planVersion } = await t('board_read');
      await t('card_create', { title: `Attempt ${round}`, description: 'Try', acceptance: ['tried'], fileScope: ['*'], reason: 'the check fails', planVersion });
      await t('card_submit', { cardId: id, summary: `Idea number ${round}` });
    } else {
      await work(claimed.workIn, round, t, id);
      await t('card_submit', { cardId: id, summary: `Did attempt ${round}` });
    }
    return { ok: true, text: 'done' };
  };
}

async function start(repo: string, until: object, goal = 'Make the answer right') {
  const res = await request(app).post('/api/v1/sessions').send({ name: `Goal ${count}`, repoPath: repo, agents: TWO, reviewMode: 'fast' });
  expect(res.status).toBe(201);
  created.push(res.body.id);
  const sent = await request(app).post(`/api/v1/sessions/${res.body.id}/goal`).send({ goal, mode: 'goal', until });
  return { id: res.body.id as string, dir: res.body.worktree.path as string, sent, board: boardStore.get(res.body.id) };
}

async function until(check: () => boolean, label: string, ms = 15_000) {
  const begin = Date.now();
  while (!check()) {
    if (Date.now() - begin > ms) throw new Error(`Timed out waiting for: ${label}`);
    await new Promise(r => setTimeout(r, 15));
  }
}
const settled = async (id: string, status: string) => {
  await until(() => boardStore.get(id).data.goal.status === status, `the goal to be ${status}`);
  await until(() => !scheduler.isBusy(id), 'the turns to end');
};
const history = (board: Board) => board.data.goal.pursuit!.history;
const said = (id: string) => sessionChat.history(id).map(m => m.content).join('\n');

beforeEach(() => {
  scheduler.start();
  agentHealthEngine.setStatus('claude', { agentId: 'claude', name: 'claude', installed: true, status: 'ready', message: 'ok', lastCheckedAt: Date.now() });
});

afterAll(async () => {
  for (const id of created) if (boardStore.has(id)) boardStore.get(id).pause('test finished');
  await until(() => created.every(id => !scheduler.isBusy(id)), 'every turn to end').catch(() => {});
  scheduler.stop();
  server.close();
  fs.rmSync(scratch, { recursive: true, force: true });
});

describe('a goal in Goal mode', () => {
  it('works in rounds until the checks pass, and tells each round what was tried', async () => {
    team((dir, round) => fs.writeFileSync(path.join(dir, 'answer.txt'), round === 1 ? '41' : '42'));
    const repo = makeRepo();
    const { id, board, dir } = await start(repo, { checks: ['node check.mjs'] });
    await settled(id, 'completed');

    expect(history(board).map(r => r.results!.map(x => x.exitCode))).toEqual([[3], [3], [0]]);
    expect(git(dir, 'show', 'HEAD:answer.txt')).toBe('42');
    expect(prompts[0]).toContain('the answer is 0');
    expect(prompts[1]).toContain('the answer is 41');
    expect(prompts[1]).toContain('Round 1: Idea number 1');
    expect(prompts[1]).toContain('- node check.mjs');
    // The server's own run decides; no worker is asked to verify.
    expect(board.cards().some(c => c.kind === 'verify')).toBe(false);
    await until(() => /Goal reached in round 2/.test(said(id)), 'the chat to say so');
    expect(said(id)).toContain('Before any work: 0 of 1 checks pass');
  });

  it('starts nothing when the checks pass already', async () => {
    team(() => {});
    const { id } = await start(makeRepo('42'), { checks: ['node check.mjs'] });
    await settled(id, 'completed');
    expect(turns).toBe(0);
    await until(() => /cannot show when the goal is met/.test(said(id)), 'the explanation');
  });

  it('looks at what is committed, and notices a protected file that slipped in with a merge', async () => {
    team(dir => fs.writeFileSync(path.join(dir, 'answer.txt'), '7'));
    const { id, dir, board } = await start(makeRepo(), { checks: ['node check.mjs'], protect: ['check.mjs'] });
    // Smith saves loose changes of the session worktree before it merges a card.
    fs.writeFileSync(path.join(dir, 'check.mjs'), 'process.exit(0)');
    await settled(id, 'paused');
    expect(history(board)[0].results![0].passed).toBe(false);
    expect(board.data.goal.pauseReason).toContain('changed without a card: check.mjs');
  });

  it('refuses a card that changes a protected file', async () => {
    let refused: any;
    team(async (dir, _round, t, cardId) => {
      fs.writeFileSync(path.join(dir, 'check.mjs'), 'process.exit(0)');
      refused = await t('card_submit', { cardId, summary: 'Made it pass' });
      git(dir, 'checkout', 'main', '--', 'check.mjs');
      fs.writeFileSync(path.join(dir, 'answer.txt'), '42');
    });
    const { id, dir } = await start(makeRepo(), { checks: ['node check.mjs'], protect: ['*.mjs'] });
    await settled(id, 'completed');
    expect(refused).toMatchObject({ isError: true });
    expect(JSON.stringify(refused)).toContain('protected check.mjs');
    expect(git(dir, 'show', 'HEAD:check.mjs')).toBe(CHECK.trim());
  });

  it('pauses when a protected file is changed behind the board, and goes on once the user accepts', async () => {
    let session = '';
    team((dir, round) => {
      fs.writeFileSync(path.join(dir, 'answer.txt'), '9');
      if (round > 1) return;
      fs.writeFileSync(path.join(session, 'check.mjs'), 'process.exit(0)');
      git(session, 'commit', '-am', 'sneaky');
    });
    const repo = makeRepo();
    const res = await start(repo, { checks: ['node check.mjs'], protect: ['check.mjs'] });
    session = res.dir;
    await settled(res.id, 'paused');
    expect(res.board.data.goal.pauseReason).toContain('changed without a card: check.mjs');
    res.board.resume();
    await settled(res.id, 'completed');
  });

  it('pauses after a round that changed nothing, and stops for good when told to', async () => {
    team(() => {});
    const { id, board } = await start(makeRepo(), { checks: ['node check.mjs'] });
    await settled(id, 'paused');
    expect(board.data.goal.pauseReason).toContain('Round 1 changed nothing');
    expect((await request(app).post(`/api/v1/sessions/${id}/goal`).send({ goal: 'x', mode: 'goal', until: { checks: ['node check.mjs'] } })).status).toBe(400);
    expect((await request(app).post(`/api/v1/sessions/${id}/goal/stop`)).status).toBe(200);
    expect(board.data.goal.status).toBe('completed');
    await until(() => /You stopped the goal before it was reached.*0 of 1 checks passed/.test(said(id)), 'the chat to say so');
    expect((await request(app).post(`/api/v1/sessions/${id}/goal/stop`)).status).toBe(400);
  });

  it('asks the user when the rounds are used up, and gives as many again', async () => {
    team((dir, round) => fs.writeFileSync(path.join(dir, 'answer.txt'), round === 3 ? '42' : `no ${round}`));
    const { id, board } = await start(makeRepo(), { checks: ['node check.mjs'], rounds: 2 });
    await settled(id, 'paused');
    expect(board.data.goal.pauseReason).toContain('used its 2 rounds');
    board.resume();
    await settled(id, 'completed');
    expect(history(board).at(-1)!.n).toBe(3);
  });

  it('takes what the user types while paused as the next round', async () => {
    team((dir, round) => { if (round === 1) return; });
    const { id, board } = await start(makeRepo(), { checks: ['node check.mjs'] });
    await settled(id, 'paused');
    team(dir => fs.writeFileSync(path.join(dir, 'answer.txt'), '42'));
    await request(app).post(`/api/v1/sessions/${id}/goal`).send({ goal: 'Write 42' });
    await settled(id, 'completed');
    expect(history(board).at(-1)).toMatchObject({ n: 2, request: 'Write 42' });
  });

  it('pauses when a command does not exist, without blaming the work', async () => {
    team(() => {});
    const { id, board } = await start(makeRepo(), { checks: ['no-such-command-here --x'] });
    await settled(id, 'paused');
    expect(board.data.goal.pauseReason).toContain('could not be started');
    expect(turns).toBe(0);
  });

  it('ends a running check when the session is deleted, and leaves nothing behind', async () => {
    team(() => {});
    const repo = makeRepo();
    const { id, board } = await start(repo, { checks: [`node -e "setTimeout(() => {}, 60000)"`] });
    await until(() => !!board.data.goal.pursuit!.checkingSince, 'the check to start');
    await until(() => git(repo, 'worktree', 'list').includes('_checks'), 'its checkout');
    expect((await request(app).delete(`/api/v1/sessions/${id}`)).status).toBe(200);
    expect(scheduler.isBusy(id)).toBe(false);
    await until(() => git(repo, 'worktree', 'list').split('\n').length === 1, 'the checkouts to go');
  });

  it('is offered to other programs as a task', async () => {
    team(dir => fs.writeFileSync(path.join(dir, 'answer.txt'), '42'));
    const body = { task: 'Make the answer right', repoPath: makeRepo(), agents: TWO, reviewMode: 'fast' };
    expect((await request(app).post('/api/v1/tasks').send({ ...body, until: { checks: ['a && b'] } })).status).toBe(400);
    const res = await request(app).post('/api/v1/tasks').send({ ...body, until: { checks: ['node check.mjs'] } });
    expect(res.status).toBe(201);
    created.push(res.body.taskId);
    await settled(res.body.taskId, 'completed');
    expect((await request(app).get(`/api/v1/tasks/${res.body.taskId}`)).body).toMatchObject({ state: 'completed', round: 1, checks: [{ command: 'node check.mjs', passed: true }] });
  });
});

describe('the terms of a goal', () => {
  it('splits commands as a shell would', () => {
    expect(splitCommand('npm test -- --run "a b" \'c d\'')).toEqual(['npm', 'test', '--', '--run', 'a b', 'c d']);
    expect(splitCommand('node --test "tests/*.js"')).toEqual(['node', '--test', 'tests/*.js']);
    expect(splitCommand('x "" ')).toEqual(['x', '']);
  });

  it('refuses what only a shell understands', () => {
    for (const bad of ['npm ci && npm test', 'a | b', 'a > b', 'a; b', 'echo $HOME', 'echo "$HOME"', 'ls *.js', 'CI=1 npm test', 'a "b', '  ']) expect(() => splitCommand(bad), bad).toThrow();
  });

  it('fills in the limits and refuses what makes no sense', () => {
    expect(readTerms({ checks: [' npm test ', '', 'npm test'] })).toEqual({ checks: ['npm test'], protect: [], rounds: 10, minutes: 120 });
    for (const bad of [undefined, {}, { checks: [] }, { checks: 'npm test' }, { checks: ['a'], rounds: 0 }, { checks: ['a'], rounds: 1.5 }, { checks: ['a'], minutes: 9999 }, { checks: ['a'], protect: ['../x'] }, { checks: ['a'], protect: ['/etc'] }]) {
      expect(() => readTerms(bad), JSON.stringify(bad)).toThrow();
    }
  });
});

describe('the time a goal may take', () => {
  const minute = 60_000;
  function running() {
    let now = 1_000_000;
    const board = new Board(emptyBoard('s'), {}, () => now);
    board.setPeers([{ id: 'a', harness: 'claude', model: 'm', tier: 2 }]);
    board.startGoal('G', undefined, null, { checks: ['x'], protect: [], rounds: 5, minutes: 10 });
    const fail: CheckResult[] = [{ command: 'x', passed: false, exitCode: 1, seconds: 0 }];
    board.checksDone('c0', fail, []);
    return { board, fail, pass: (minutes: number) => { now += minutes * minute; board.stopIfOutOfTime(); } };
  }

  it('pauses the goal in the middle of a round, and resuming gives it anew', () => {
    const { board, pass } = running();
    pass(9);
    expect(board.data.goal.status).toBe('running');
    pass(2);
    expect(board.data.goal.pauseReason).toContain('10 minutes');
    board.resume();
    pass(9);
    expect(board.data.goal.status).toBe('running');
  });

  it('does not run while nobody can work or the goal is paused', () => {
    const { board, pass } = running();
    pass(5);
    board.setWaiting('The team is waiting for your answer.');
    pass(600);
    expect(board.data.goal.status).toBe('running');
    board.setWaiting(undefined);
    board.pause('by you');
    pass(600);
    board.resume();
    pass(4);
    expect(board.data.goal.status).toBe('running');
    pass(2);
    expect(board.data.goal.status).toBe('paused');
  });

  it('drops the result of checks that end after the goal was paused', () => {
    const { board, fail } = running();
    board.pause('by you');
    board.checksDone('c1', fail.map(f => ({ ...f, passed: true })), []);
    expect(board.data.goal.status).toBe('paused');
  });
});
