import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, it, expect, afterAll, vi } from 'vitest';
import request from 'supertest';
import { app, server, isAllowedOrigin } from '../src/server/index.ts';
import { worktreeManager, assertSafeRef } from '../src/server/worktree-manager.ts';
import { ptyManager } from '../src/server/pty-manager.ts';
import { runCli } from '../src/server/process-utils.ts';
import { config, parseAllowedOrigins } from '../src/server/config.ts';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'smith-hardening-'));

function git(cwd: string, ...args: string[]) {
  return execFileSync(
    'git',
    ['-c', 'user.name=Test', '-c', 'user.email=test@local', '-c', 'commit.gpgsign=false', ...args],
    { cwd, stdio: 'pipe' }
  ).toString();
}

function makeRepo(name: string): string {
  const repo = path.join(scratch, name);
  fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'file.txt'), 'base\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'base');
  return repo;
}

afterAll(() => {
  server.close();
  fs.rmSync(scratch, { recursive: true, force: true });
});

describe('Request origin policy', () => {
  it('allows the local UI and non-browser clients, rejects foreign websites', () => {
    expect(isAllowedOrigin(undefined)).toBe(true);
    expect(isAllowedOrigin('http://localhost:5173')).toBe(true);
    expect(isAllowedOrigin('http://127.0.0.1:4100')).toBe(true);
    expect(isAllowedOrigin('tauri://localhost')).toBe(true);
    expect(isAllowedOrigin('https://evil.example')).toBe(false);
    expect(isAllowedOrigin('http://localhost.evil.example')).toBe(false);
    expect(isAllowedOrigin('null')).toBe(false);
  });

  it('refuses cross-site requests before they reach a route', async () => {
    const res = await request(app)
      .post('/api/v1/system/pty/create')
      .set('Origin', 'https://evil.example')
      .send({ command: '/bin/sh' });
    expect(res.status).toBe(403);
  });

  it('allows exactly the origins the user configured', async () => {
    config.allowedOrigins = parseAllowedOrigins(['https://smith.example']);
    try {
      expect(isAllowedOrigin('https://smith.example')).toBe(true);
      expect(isAllowedOrigin('http://smith.example')).toBe(false);
      expect(isAllowedOrigin('https://smith.example:8443')).toBe(false);
      expect(isAllowedOrigin('https://smith.example.evil.example')).toBe(false);
      const res = await request(app).get('/api/v1/system/config').set('Origin', 'https://smith.example');
      expect(res.status).toBe(200);
    } finally {
      config.allowedOrigins = [];
    }
  });

  it('ignores configured values that are not one exact web origin', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(parseAllowedOrigins(undefined)).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
    expect(parseAllowedOrigins('https://a.example')).toEqual([]);
    expect(parseAllowedOrigins(['*', 'https://*.example', 'null', 'file:///x', 'https://a.example/path', 7])).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(7);
    expect(parseAllowedOrigins(['HTTPS://A.example:443/', 'https://a.example', 'http://b.example:81'])).toEqual(['https://a.example', 'http://b.example:81']);
    warn.mockRestore();
  });

  it('keeps the origins in the file when settings are saved, and takes none from the API', () => {
    const file = path.join(config.storageDir, 'config.json');
    fs.writeFileSync(file, JSON.stringify({ app: { allowedOrigins: ['https://smith.example'] } }));
    try {
      config.saveConfig({ app: { defaultRepoPath: '', allowedOrigins: ['https://evil.example'] } as any });
      expect(JSON.parse(fs.readFileSync(file, 'utf-8')).app.allowedOrigins).toEqual(['https://smith.example']);
      expect(isAllowedOrigin('https://evil.example')).toBe(false);
    } finally {
      fs.rmSync(file, { force: true });
    }
  });
});

describe('Configuration defaults', () => {
  it('ships no embedded API key and binds to loopback', () => {
    const source = fs.readFileSync(path.join(process.cwd(), 'src/server/config.ts'), 'utf-8');
    expect(source).not.toMatch(/sk-[A-Za-z0-9_-]{20,}/);
    if (!process.env.HOST) expect(config.host).toBe('127.0.0.1');
  });
});

describe('CLI spawning', () => {
  it('passes multi-line arguments verbatim instead of through a shell', async () => {
    const marker = path.join(scratch, 'injected');
    const prompt = `first line; touch ${marker}\nsecond $(touch ${marker}) line`;
    const res = await runCli(process.execPath, ['-e', 'process.stdout.write(process.argv[1])', prompt]);
    expect(res.code).toBe(0);
    expect(res.stdout).toBe(prompt);
    expect(fs.existsSync(marker)).toBe(false);
  });

  it('reports a missing binary instead of throwing', async () => {
    const res = await runCli(path.join(scratch, 'no-such-binary'), ['--version'], { timeoutMs: 2000 });
    expect(res.code).not.toBe(0);
    expect(res.spawnError).toBeTruthy();
  });
});

describe('PTY manager', () => {
  /** Everything a terminal prints until it ends. */
  const finished = (id: string) => {
    let output = '';
    return new Promise<{ output: string; code: number | null }>(resolve => {
      const onData = (event: { ptyId: string; data: string }) => { if (event.ptyId === id) output += event.data; };
      const onExit = (event: { ptyId: string; code: number | null }) => {
        if (event.ptyId !== id) return;
        ptyManager.off('pty:data', onData);
        ptyManager.off('pty:exit', onExit);
        resolve({ output, code: event.code });
      };
      ptyManager.on('pty:data', onData);
      ptyManager.on('pty:exit', onExit);
    });
  };

  it('is a real terminal: it has a TTY, a size that follows the window, and Ctrl-C', async () => {
    const done = finished('pty-real');
    const info = await ptyManager.createPTY('pty-real', scratch, { shell: '/bin/sh', cols: 90, rows: 30 });
    expect(info).toMatchObject({ ptyId: 'pty-real', cwd: scratch, tty: true });
    expect(ptyManager.list()).toContainEqual(info);
    const sees = async (text: string) => {
      for (let i = 0; i < 200 && !ptyManager.replay('pty-real')?.includes(text); i++) await new Promise(r => setTimeout(r, 20));
      expect(ptyManager.replay('pty-real')).toContain(text);
    };
    ptyManager.writePTY('pty-real', 'test -t 0 && stty size\r');
    await sees('30 90');
    ptyManager.resizePTY('pty-real', 100, 40);
    ptyManager.resizePTY('pty-real', -1, 0);
    ptyManager.writePTY('pty-real', 'stty size\r');
    await sees('40 100');
    ptyManager.writePTY('pty-real', 'echo started; sleep 60\r');
    await sees('\nstarted');
    ptyManager.writePTY('pty-real', '\x03');
    // Ctrl-C drops what was typed but not read yet, so wait for the prompt.
    for (let i = 0; i < 200 && !/\^C\s+\S*[$#] $/.test(ptyManager.replay('pty-real') ?? ''); i++) await new Promise(r => setTimeout(r, 20));
    ptyManager.writePTY('pty-real', 'exit 3\r');
    expect((await done).code).toBe(3);
    expect(ptyManager.replay('pty-real')).toBeUndefined();
  });

  it('starts with a command, stays open after it, and keeps the settings of the server to itself', async () => {
    process.env.DIST_PATH = 'server-only';
    try {
      const done = finished('pty-run');
      await ptyManager.createPTY('pty-run', scratch, { shell: '/bin/sh', run: `echo "[$DIST_PATH]" 'it'"'"'s'` });
      ptyManager.writePTY('pty-run', 'echo still here; exit\r');
      const { output } = await done;
      expect(output).toContain('$ echo "[$DIST_PATH]"');
      expect(output).toContain("\n[] it's");
      // After the prompt, or on a line of its own: what is typed early may be echoed before the prompt.
      expect(output).toMatch(/(\n|\$ )still here/);
    } finally {
      delete process.env.DIST_PATH;
    }
  });

  it('survives a shell that cannot be spawned', async () => {
    const done = finished('pty-missing');
    await ptyManager.createPTY('pty-missing', scratch, { shell: path.join(scratch, 'no-such-shell') });
    await done;
    expect(ptyManager.list().some(t => t.ptyId === 'pty-missing')).toBe(false);
  });

  it('rejects a working directory that does not exist', async () => {
    const res = await request(app)
      .post('/api/v1/system/pty/create')
      .send({ cwd: path.join(scratch, 'missing-dir') });
    expect(res.status).toBe(400);
  });
});

describe('Worktree manager safety', () => {
  it('rejects refs that git would parse as options', () => {
    expect(() => assertSafeRef('--upload-pack=evil')).toThrow();
    expect(() => assertSafeRef('main; rm -rf ~')).toThrow();
    expect(() => assertSafeRef('a..b')).toThrow();
    expect(assertSafeRef('smith/my-feature_1')).toBe('smith/my-feature_1');
  });

  it('never commits, resets or cleans the parent repo from a non-worktree directory', async () => {
    const repo = makeRepo('parent');
    const fakeWorktree = path.join(repo, '.worktrees', 'fake');
    fs.mkdirSync(fakeWorktree, { recursive: true });
    fs.writeFileSync(path.join(repo, 'file.txt'), 'uncommitted user work\n');
    fs.writeFileSync(path.join(repo, 'untracked.txt'), 'keep me\n');
    const headBefore = git(repo, 'rev-parse', 'HEAD');

    expect(await worktreeManager.isWorktreeRoot(fakeWorktree)).toBe(false);
    await expect(worktreeManager.commit(fakeWorktree, 'should not land')).rejects.toThrow(/not a git worktree/);

    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      await worktreeManager.discardWorktree(repo, fakeWorktree, 'smith/fake');
    } finally {
      process.env.NODE_ENV = prevEnv;
    }

    expect(git(repo, 'rev-parse', 'HEAD')).toBe(headBefore);
    expect(fs.readFileSync(path.join(repo, 'file.txt'), 'utf-8')).toBe('uncommitted user work\n');
    expect(fs.existsSync(path.join(repo, 'untracked.txt'))).toBe(true);
  });

  it('commits inside a real worktree with shell metacharacters in the message', async () => {
    const repo = makeRepo('real');
    const info = await worktreeManager.createWorktree(repo, 'smith/feature', 'main');
    expect(await worktreeManager.isWorktreeRoot(info.path)).toBe(true);

    const marker = path.join(scratch, 'commit-injected');
    fs.writeFileSync(path.join(info.path, 'new.txt'), 'hello\n');
    const message = `feat: "quoted" $(touch ${marker}) \`touch ${marker}\``;
    await worktreeManager.commit(info.path, message);

    expect(fs.existsSync(marker)).toBe(false);
    expect(git(info.path, 'log', '-1', '--format=%s').trim()).toBe(message);
  });

  it('reports a failed git worktree creation instead of returning a scratch directory', async () => {
    const repo = makeRepo('busy-branch');
    git(repo, 'checkout', '-b', 'smith/busy');
    await expect(worktreeManager.createWorktree(repo, 'smith/busy', 'main')).rejects.toThrow(/Could not create the Git worktree/);
    expect(fs.existsSync(path.join(repo, '.worktrees', 'smith-busy'))).toBe(false);
    expect(git(repo, 'branch', '--show-current').trim()).toBe('smith/busy');
  });

  it('reuses a real session worktree and its existing branch', async () => {
    const repo = makeRepo('reuse');
    const first = await worktreeManager.createWorktree(repo, 'smith/reuse', 'main');
    const second = await worktreeManager.createWorktree(repo, 'smith/reuse', 'main');
    expect(second.path).toBe(first.path);
    await worktreeManager.removeWorktree(repo, first.path);
    const recreated = await worktreeManager.createWorktree(repo, 'smith/reuse', 'main');
    expect(await worktreeManager.isWorktreeRoot(recreated.path)).toBe(true);
    expect(git(recreated.path, 'branch', '--show-current').trim()).toBe('smith/reuse');
  });

  it('reports a conflicting merge as a failure and leaves the repo clean', async () => {
    const repo = makeRepo('conflict');
    git(repo, 'checkout', '-b', 'smith/conflict');
    fs.writeFileSync(path.join(repo, 'file.txt'), 'branch side\n');
    git(repo, 'commit', '-am', 'branch change');
    git(repo, 'checkout', 'main');
    fs.writeFileSync(path.join(repo, 'file.txt'), 'main side\n');
    git(repo, 'commit', '-am', 'main change');

    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    let result;
    try {
      result = await worktreeManager.mergeWorktree(repo, 'smith/conflict', 'main');
    } finally {
      process.env.NODE_ENV = prevEnv;
    }

    expect(result.success).toBe(false);
    expect(result.commit).toBe('');
    expect(fs.existsSync(path.join(repo, '.git', 'MERGE_HEAD'))).toBe(false);
    expect(git(repo, 'status', '--porcelain').trim()).toBe('');
  });
});

describe('Merging into a base that is checked out in another worktree', () => {
  const setUp = async (name: string) => {
    const repo = makeRepo(name);
    const base = await worktreeManager.createWorktree(repo, 'smith/first', 'main');
    const next = await worktreeManager.createWorktree(repo, 'smith/second', 'smith/first');
    fs.writeFileSync(path.join(next.path, 'file.txt'), 'second session\n');
    git(next.path, 'commit', '-am', 'second session change');
    return { repo, base: base.path };
  };

  it('merges there and leaves the repository on its own branch', async () => {
    const { repo, base } = await setUp('base-open');
    const result = await worktreeManager.mergeWorktree(repo, 'smith/second', 'smith/first');
    expect(result.message).toBe('Successfully merged smith/second into smith/first.');
    expect(fs.readFileSync(path.join(base, 'file.txt'), 'utf8')).toBe('second session\n');
    expect(git(base, 'status', '--porcelain').trim()).toBe('');
    expect(git(repo, 'branch', '--show-current').trim()).toBe('main');
  });

  it('leaves a merge that was already under way there alone', async () => {
    const { repo, base } = await setUp('base-merging');
    git(repo, 'checkout', '-b', 'other', 'main');
    fs.writeFileSync(path.join(repo, 'other.txt'), 'other\n');
    git(repo, 'add', 'other.txt');
    git(repo, 'commit', '-m', 'other change');
    git(repo, 'checkout', 'main');
    git(base, 'merge', '--no-ff', '--no-commit', 'other');

    const result = await worktreeManager.mergeWorktree(repo, 'smith/second', 'smith/first');
    expect(result.success).toBe(false);
    expect(result.message).toContain('unfinished merge');
    expect(git(base, 'rev-parse', '--verify', 'MERGE_HEAD').trim()).not.toBe('');
  });
});

describe('Merging into a base that only a remote has', () => {
  it('puts the merge on a local branch that tracks it', async () => {
    const origin = makeRepo('remote-origin');
    git(origin, 'branch', 'release');
    const repo = path.join(path.dirname(origin), 'remote-clone');
    git(path.dirname(origin), 'clone', '-q', origin, repo);
    git(repo, 'config', 'user.name', 'Test');
    git(repo, 'config', 'user.email', 'test@example.com');
    const session = await worktreeManager.createWorktree(repo, 'smith/remote-base', 'origin/release');
    fs.writeFileSync(path.join(session.path, 'file.txt'), 'session\n');
    git(session.path, 'commit', '-am', 'session change');

    const result = await worktreeManager.mergeWorktree(repo, 'smith/remote-base', 'origin/release');
    expect(result.message).toBe('Successfully merged smith/remote-base into release.');
    expect(git(repo, 'show', 'release:file.txt')).toBe('session\n');
    expect(git(repo, 'rev-parse', '--abbrev-ref', 'release@{upstream}').trim()).toBe('origin/release');
    expect(git(origin, 'show', 'release:file.txt')).not.toBe('session\n');
  });
});

describe('Where a session branch stands', () => {
  const commitIn = (dir: string, text: string) => {
    fs.writeFileSync(path.join(dir, 'file.txt'), text);
    git(dir, 'commit', '-am', text.trim());
  };
  const clone = (name: string) => {
    const origin = path.join(scratch, `${name}.git`);
    git(scratch, 'clone', '-q', '--bare', makeRepo(`${name}-seed`), origin);
    const repo = path.join(scratch, name);
    git(scratch, 'clone', '-q', origin, repo);
    return { origin, repo };
  };

  it('is merged after a merge, and no longer once it has new commits', async () => {
    const repo = makeRepo('state-merge');
    const session = await worktreeManager.createWorktree(repo, 'smith/state', 'main');
    commitIn(session.path, 'one\n');
    const state = () => worktreeManager.branchState(repo, session);
    expect(await state()).toEqual({ base: 'main', mergedInto: null, remote: null, pushed: false });
    expect((await worktreeManager.mergeWorktree(repo, 'smith/state', 'main')).success).toBe(true);
    expect(await state()).toMatchObject({ mergedInto: 'main' });
    commitIn(session.path, 'two\n');
    expect(await state()).toMatchObject({ mergedInto: null });
    expect(await worktreeManager.pushBranch(repo, session)).toMatchObject({ success: false, message: expect.stringContaining('no remote') });
  });

  it('is pushed after a push, which goes to a branch of its own and not to the base', async () => {
    const { origin, repo } = clone('state-push');
    const session = await worktreeManager.createWorktree(repo, 'smith/state', 'origin/main');
    commitIn(session.path, 'one\n');
    const state = () => worktreeManager.branchState(repo, session);
    expect(await state()).toEqual({ base: 'main', mergedInto: null, remote: 'origin', pushed: false });
    expect(await worktreeManager.pushBranch(repo, session)).toEqual({ success: true, message: 'Pushed smith/state to origin.' });
    expect(await state()).toMatchObject({ pushed: true });
    expect(git(origin, 'show', 'smith/state:file.txt')).toBe('one\n');
    expect(git(origin, 'show', 'main:file.txt')).toBe('base\n');
    commitIn(session.path, 'two\n');
    expect(await state()).toMatchObject({ pushed: false });
    // The merge goes into the local main; origin/main does not have it.
    await worktreeManager.mergeWorktree(repo, 'smith/state', 'origin/main');
    expect(await state()).toMatchObject({ mergedInto: 'main' });
  });

  it('follows the upstream of a branch the user had, and never overwrites what is there', async () => {
    const { origin, repo } = clone('state-existing');
    git(repo, 'push', '-q', 'origin', 'main:theirs');
    git(repo, 'branch', '--track', 'mine', 'origin/theirs');
    const dir = path.join(repo, '.worktrees', 'mine');
    git(repo, 'worktree', 'add', '-q', dir, 'mine');
    const session = { path: dir, branch: 'mine', baseBranch: 'main', isClean: true, dirtyFiles: [], startCommit: git(repo, 'rev-parse', 'mine').trim() };
    commitIn(dir, 'one\n');
    expect((await worktreeManager.pushBranch(repo, session)).success).toBe(true);
    expect(git(origin, 'show', 'theirs:file.txt')).toBe('one\n');

    git(dir, 'commit', '--amend', '-m', 'rewritten');
    const refused = await worktreeManager.pushBranch(repo, session);
    expect(refused).toMatchObject({ success: false, message: expect.stringContaining('rejected') });
    expect(git(origin, 'log', '-1', '--format=%s', 'theirs').trim()).toBe('one');
  });
});

describe('Worktree file endpoint', () => {
  it('serves files from a .worktrees checkout and blocks prefix-sibling and absolute paths', async () => {
    const repo = makeRepo('served');
    const sibling = `${repo}-secrets`;
    fs.mkdirSync(sibling, { recursive: true });
    fs.writeFileSync(path.join(sibling, 'secret.txt'), 'top secret');

    const created = await request(app)
      .post('/api/v1/sessions')
      .send({ name: 'Hardening Files', repoPath: repo });
    expect(created.status).toBe(201);
    const sessionId = created.body.id;
    const worktreePath: string = created.body.worktree.path;
    expect(worktreePath).toContain('.worktrees');
    fs.writeFileSync(path.join(worktreePath, 'note.txt'), 'from worktree');

    const ok = await request(app).get(`/api/v1/sessions/${sessionId}/worktree/file?path=note.txt`);
    expect(ok.status).toBe(200);
    expect(ok.text).toBe('from worktree');
    expect(ok.headers['content-security-policy']).toContain('sandbox');

    const siblingRes = await request(app)
      .get(`/api/v1/sessions/${sessionId}/worktree/file`)
      .query({ path: path.join(sibling, 'secret.txt') });
    expect(siblingRes.status).toBe(403);

    const relSibling = await request(app)
      .get(`/api/v1/sessions/${sessionId}/worktree/file`)
      .query({ path: `../../../${path.basename(sibling)}/secret.txt` });
    expect(relSibling.status).toBe(403);

    await request(app).delete(`/api/v1/sessions/${sessionId}`);
  });

  it('rejects a session whose base branch is not a plain ref', async () => {
    const res = await request(app)
      .post('/api/v1/sessions')
      .send({ name: 'Bad Base', repoPath: makeRepo('badbase'), baseBranch: 'main; touch /tmp/x' });
    expect(res.status).toBe(400);
  });

  it('rejects a missing base branch without saving a broken session', async () => {
    const repo = makeRepo('missing-base');
    const before = await request(app).get('/api/v1/sessions');
    const res = await request(app).post('/api/v1/sessions')
      .send({ name: 'Missing Base', repoPath: repo, baseBranch: 'does-not-exist' });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('Base branch "does-not-exist" was not found');
    expect(fs.existsSync(path.join(repo, '.worktrees'))).toBe(false);
    const after = await request(app).get('/api/v1/sessions');
    expect(after.body.count).toBe(before.body.count);
  });

  it('rejects missing paths and plain directories without creating a repository or overwriting files', async () => {
    const missing = path.join(scratch, 'missing-repo');
    const plain = path.join(scratch, 'plain-dir');
    fs.mkdirSync(plain);
    fs.writeFileSync(path.join(plain, '.gitignore'), 'keep-my-rules\n');
    for (const repoPath of [missing, plain]) {
      const res = await request(app).post('/api/v1/sessions').send({ name: 'Bad Path', repoPath });
      expect(res.status).toBe(400);
      expect(res.body.error).toContain('root of an existing Git repository');
      expect(fs.existsSync(path.join(repoPath, '.git'))).toBe(false);
    }
    expect(fs.existsSync(missing)).toBe(false);
    expect(fs.readFileSync(path.join(plain, '.gitignore'), 'utf-8')).toBe('keep-my-rules\n');
  });
});
