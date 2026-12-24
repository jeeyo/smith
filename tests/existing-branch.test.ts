import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app, server } from '../src/server/index.ts';
import { agentHealthEngine } from '../src/server/agent-health.ts';
import { boardStore } from '../src/server/board-store.ts';
import { scheduler } from '../src/server/scheduler.ts';
import type { Session } from '../src/shared/types.ts';

/** A session that continues a branch the user already has, instead of making one of its own. */

const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'smith-existing-')));
const sessions: string[] = [];
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@l', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'pipe' }).toString().trim();
const commit = (repo: string, file: string, text: string) => {
  fs.writeFileSync(path.join(repo, file), text);
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', `write ${file}`);
};

/** main, feat/x with one commit more, and origin/feat/far, which only the remote has. main is checked out. */
function makeRepo(name: string): string {
  const repo = path.join(scratch, name);
  fs.mkdirSync(repo);
  git(repo, 'init', '-b', 'main');
  commit(repo, 'a.txt', 'base\n');
  git(repo, 'switch', '-c', 'feat/far');
  commit(repo, 'far.txt', 'far\n');
  git(scratch, 'clone', '--bare', repo, `${name}.git`);
  git(repo, 'remote', 'add', 'origin', path.join(scratch, `${name}.git`));
  git(repo, 'fetch', 'origin');
  git(repo, 'switch', 'main');
  git(repo, 'branch', '-D', 'feat/far');
  git(repo, 'switch', '-c', 'feat/x');
  commit(repo, 'x.txt', 'earlier work\n');
  git(repo, 'switch', 'main');
  return repo;
}

const post = (repoPath: string, input: object) =>
  request(app).post('/api/v1/sessions').send({ name: 'Continue', repoPath, agents: [{ agentId: 'claude', model: 'm' }], ...input });
async function create(repoPath: string, input: object): Promise<Session> {
  const res = await post(repoPath, input);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  sessions.push(res.body.id);
  return res.body;
}
async function refused(repoPath: string, input: object): Promise<string> {
  const before = [git(repoPath, 'for-each-ref'), git(repoPath, 'worktree', 'list')];
  const res = await post(repoPath, input);
  expect(res.status).toBe(400);
  expect([git(repoPath, 'for-each-ref'), git(repoPath, 'worktree', 'list')]).toEqual(before);
  return res.body.error;
}
const remove = (id: string) => request(app).delete(`/api/v1/sessions/${id}`);
async function until(check: () => boolean, label: string) {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > 10_000) throw new Error(`Timed out waiting for: ${label}`);
    await new Promise(r => setTimeout(r, 15));
  }
}

beforeAll(async () => {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  scheduler.mcpUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp/board`;
  agentHealthEngine.setStatus('claude', { agentId: 'claude', name: 'claude', installed: true, status: 'ready', message: 'ok', lastCheckedAt: Date.now() });
});
afterAll(async () => {
  for (const id of sessions) await remove(id);
  scheduler.stop();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  fs.rmSync(scratch, { recursive: true, force: true });
});

describe('a session on an existing branch', () => {
  it('shows what is on it, commits finished cards to it, and leaves it there when deleted', async () => {
    const repo = makeRepo('goal');
    const start = git(repo, 'rev-parse', 'feat/x');
    // What an earlier session could have left behind must not end up in this one's cards.
    git(repo, 'branch', 'feat/x--c1', 'origin/feat/far');
    const session = await create(repo, { branch: 'feat/x' });
    expect(session.worktree).toMatchObject({ branch: 'feat/x', baseBranch: 'main', startCommit: start });
    const changes = () => request(app).get(`/api/v1/sessions/${session.id}/worktree/changes`);
    expect((await changes()).body.sets.flatMap((s: any) => s.files.map((f: any) => f.file))).toEqual(['x.txt']);

    const prompts: string[] = [];
    scheduler.turnRunner = async (_peer, req) => {
      prompts.push(req.prompt);
      const tool = async (name: string, args: object = {}) => {
        const res = await fetch(req.mcp.url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${req.mcp.token}` },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
        });
        return JSON.parse(((await res.json()) as any).result.content[0].text);
      };
      const [id] = (await tool('board_read')).claimable;
      if (!id) return { ok: true, text: '' };
      const { card } = await tool('card_claim', { cardId: id });
      if (card.kind === 'work') {
        expect(fs.readFileSync(path.join(card.worktreePath, 'x.txt'), 'utf-8')).toBe('earlier work\n');
        expect(fs.existsSync(path.join(card.worktreePath, 'far.txt'))).toBe(false);
        fs.writeFileSync(path.join(card.worktreePath, 'fix.txt'), 'fixed\n');
      }
      await tool('card_submit', { cardId: id, summary: 'done', ...(card.kind === 'verify' ? { passed: true } : {}) });
      return { ok: true, text: 'done' };
    };
    scheduler.start();
    const board = boardStore.get(session.id);
    board.startGoal('Fix it', undefined, { verify: ['true'], tasks: [{ title: 'Fix', acceptance: ['fixed'], fileScope: ['fix.txt'] }] });
    await until(() => board.data.goal.status === 'completed' && !scheduler.isBusy(session.id), 'the goal to finish');

    expect(prompts[0]).toContain('git diff main...HEAD');
    expect(git(repo, 'show', 'feat/x:fix.txt')).toBe('fixed');
    expect(git(repo, 'merge-base', start, 'feat/x')).toBe(start);
    expect(git(repo, 'branch', '--show-current')).toBe('main');
    expect(git(repo, 'status', '--porcelain')).toBe('');

    expect((await remove(session.id)).status).toBe(200);
    expect(git(repo, 'show', 'feat/x:fix.txt')).toBe('fixed');
    expect(git(repo, 'worktree', 'list').split('\n')).toHaveLength(1);
    expect(git(repo, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n')).toEqual(['feat/x', 'feat/x--c1', 'main']);
    git(repo, 'switch', 'feat/x');
  });

  it('continues a branch that only the remote has on a local one that tracks it', async () => {
    const repo = makeRepo('remote');
    const { worktree } = await create(repo, { branch: 'origin/feat/far' });
    expect(worktree.branch).toBe('feat/far');
    expect(git(repo, 'rev-parse', '--abbrev-ref', 'feat/far@{upstream}')).toBe('origin/feat/far');
    // Now there is a local one, so the remote one is no longer a choice.
    git(repo, 'worktree', 'remove', '--force', worktree.path);
    expect(await refused(repo, { branch: 'origin/feat/far' })).toContain('local branch "feat/far"');
  });

  it('is refused while the branch is checked out, whoever has it, and never touches that worktree', async () => {
    const repo = makeRepo('open');
    git(repo, 'switch', 'feat/x');
    fs.writeFileSync(path.join(repo, 'x.txt'), 'unsaved\n');
    expect(await refused(repo, { branch: 'feat/x' })).toContain(`checked out in ${repo}`);
    expect(fs.readFileSync(path.join(repo, 'x.txt'), 'utf-8')).toBe('unsaved\n');
    git(repo, 'checkout', '.');
    git(repo, 'switch', 'main');

    // One the user made in the very place Smith would have used for a branch of its own.
    const theirs = path.join(repo, '.worktrees', 'feat-x');
    git(repo, 'worktree', 'add', theirs, 'feat/x');
    fs.writeFileSync(path.join(theirs, 'x.txt'), 'unsaved\n');
    expect(await refused(repo, { branch: 'feat/x' })).toContain(theirs);
    expect(fs.readFileSync(path.join(theirs, 'x.txt'), 'utf-8')).toBe('unsaved\n');

    // Deleted by hand: Git still lists it, but nobody has the branch any more.
    fs.rmSync(theirs, { recursive: true, force: true });
    const first = await create(repo, { branch: 'feat/x' });
    expect(await refused(repo, { branch: 'feat/x' })).toContain(first.worktree.path);
  });

  it('is refused on the main branch, against itself, and on one that does not exist', async () => {
    const repo = makeRepo('refusals');
    expect(await refused(repo, { branch: 'main', baseBranch: 'feat/x' })).toContain('main branch');
    expect(await refused(repo, { branch: 'feat/x', baseBranch: 'feat/x' })).toContain('compare');
    expect(await refused(repo, { branch: 'feat/x', baseBranch: 'nope' })).toContain('"nope"');
    expect(await refused(repo, { branch: 'nope' })).toContain('"nope" was not found');
    expect(await refused(repo, { branch: '--force' })).toContain('Invalid git');
    expect(await refused(repo, { branch: ' ' })).toContain('existing branch');
  });

  it('is offered for each branch but the main one, with where it is checked out', async () => {
    const repo = makeRepo('list');
    const list = async () => (await request(app).get('/api/v1/system/branches').query({ path: repo })).body;
    expect(await list()).toMatchObject({ mainBranch: 'main', existing: [{ name: 'feat/x' }, { name: 'origin/feat/far' }] });
    git(repo, 'switch', 'feat/x');
    expect((await list()).existing[0]).toEqual({ name: 'feat/x', openAt: repo });
  });
});
