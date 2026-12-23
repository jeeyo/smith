import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { ChildProcess, execFileSync, spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { git, specText, task } from './support.ts';

/** The server as a separate process, started the ways the desktop shell and developers do. */

const root = path.resolve(import.meta.dirname, '../..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smith-boot-'));
const running: ChildProcess[] = [];

const FROM_SOURCE = ['--import', pathToFileURL(path.join(root, 'node_modules/tsx/dist/loader.mjs')).href, path.join(root, 'src/server/index.ts')];

async function freePort(): Promise<number> {
  const probe = net.createServer();
  await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address() as net.AddressInfo;
  await new Promise(resolve => probe.close(resolve));
  return port;
}

async function boot(args: string[], store: string, env: Record<string, string> = {}) {
  const port = await freePort();
  const childEnv: NodeJS.ProcessEnv = {
    ...process.env,
    PORT: String(port),
    SMITH_STORAGE_DIR: path.join(dir, store),
    // Listing models makes OpenCode record the folder it runs in; keep that out of the user's history.
    XDG_DATA_HOME: path.join(dir, 'opencode-data'),
    XDG_STATE_HOME: path.join(dir, 'opencode-state'),
    ...env
  };
  // The server does not listen when it believes it is under test.
  delete childEnv.VITEST;
  delete childEnv.NODE_ENV;
  // An empty working directory: no dist/ to serve, as on a fresh checkout.
  const cwd = fs.mkdtempSync(path.join(dir, 'cwd-'));
  const proc = spawn(process.execPath, args, { cwd, env: childEnv, stdio: 'pipe' });
  running.push(proc);
  let output = '';
  proc.stdout.on('data', d => (output += d));
  proc.stderr.on('data', d => (output += d));
  const url = `http://127.0.0.1:${port}/api/v1`;
  for (let i = 0; i < 150; i++) {
    if (proc.exitCode !== null) break;
    const ok = await fetch(`${url}/health`).then(r => r.ok, () => false);
    if (ok) return { proc, url };
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error(`The server did not become healthy (exit ${proc.exitCode}):\n${output.slice(-2000)}`);
}

async function stop(proc: ChildProcess, signal: NodeJS.Signals) {
  if (proc.exitCode !== null || proc.signalCode !== null) return;
  const exited = new Promise(resolve => proc.once('exit', resolve));
  proc.kill(signal);
  await exited;
}

afterEach(async () => {
  await Promise.all(running.splice(0).map(p => stop(p, 'SIGTERM')));
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

/** Bundles the server the way a release does, once. */
let bundle: string[] | undefined;
function fromBundle(): string[] {
  if (!bundle) {
    const file = path.join(dir, 'dist-server/index.cjs');
    execFileSync('npm', ['run', 'build:server', '--', `--outfile=${file}`], { cwd: root, stdio: 'pipe' });
    // The native part is put beside the bundle, not into it.
    fs.cpSync(path.join(root, 'dist-server/node_modules'), path.join(dir, 'dist-server/node_modules'), { recursive: true });
    bundle = [file];
  }
  return bundle;
}

describe('The server starts', () => {
  it('from source on a fresh checkout', async () => {
    await boot(FROM_SOURCE, 'source');
  });

  it('from the bundle the desktop app ships', async () => {
    await boot(fromBundle(), 'bundle');
  });

  it.each([['source', () => FROM_SOURCE], ['bundle', fromBundle]])('with real terminals, from the %s', async (name, args) => {
    const { url } = await boot(args(), `terminal-${name}`);
    const out = path.join(dir, `terminal-${name}.txt`);
    const res = await fetch(`${url}/system/pty/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: '/bin/sh', cwd: dir, run: `test -t 0 && echo yes > '${out}'` })
    });
    expect(await res.json()).toMatchObject({ tty: true, cwd: dir });
    await expect.poll(() => fs.existsSync(out) && fs.readFileSync(out, 'utf8'), { timeout: 5000 }).toBe('yes\n');
    expect((await (await fetch(`${url}/system/pty`)).json()).terminals).toHaveLength(1);
  });
});

/** A server whose only worker is the fake CLI, with a goal under way and its card claimed. */
async function bootWithAgentAtWork(name: string) {
  const home = path.join(dir, name);
  const repo = path.join(home, 'repo');
  const runs = path.join(home, 'runs.jsonl');
  fs.mkdirSync(path.join(repo, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'docs/spec.md'), specText([task('Work', 'a.txt')]));
  git(repo, 'init', '-b', 'main');
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'base');

  const bin = path.join(home, 'claude');
  const script = path.join(root, 'tests/validation/fixtures/fake-agent.mjs');
  fs.writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${script}" claude "$@"\n`, { mode: 0o755 });
  fs.mkdirSync(path.join(home, 'store'));
  fs.writeFileSync(path.join(home, 'store/config.json'), JSON.stringify({ agentBinaries: { claude: bin } }));

  const store = `${name}/store`;
  const env = { FAKE_AGENT_LOG: runs };
  const { proc, url } = await boot(fromBundle(), store, { ...env, FAKE_AGENT_MODE: 'hang' });
  const post = (route: string, body: object) =>
    fetch(url + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json() as any);
  const session = await post('/sessions', { name: 'R', repoPath: repo, agents: [{ agentId: 'claude', model: 'opus' }], reviewMode: 'fast' });
  await post(`/sessions/${session.id}/goal`, { goal: 'docs/spec.md' });
  await waitForBoard(url, session.id, b => Object.values<any>(b.cards)[0].state === 'claimed');
  const agents = (): number[] => fs.readFileSync(runs, 'utf-8').split('\n').filter(Boolean).map(l => JSON.parse(l).pid);
  return { proc, session, agents, restart: () => boot(fromBundle(), store, env) };
}

async function waitForBoard(url: string, sessionId: string, check: (board: any) => boolean) {
  let board: any;
  for (let i = 0; i < 100; i++) {
    board = ((await fetch(`${url}/sessions/${sessionId}/board`).then(r => r.json())) as any).board;
    if (check(board)) return;
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error(`The board did not get there: ${JSON.stringify(board.goal)}`);
}

function killAgents(pids: number[]): number[] {
  return pids.filter(pid => {
    try {
      return process.kill(pid, 'SIGKILL');
    } catch {
      return false;
    }
  });
}

describe('Quitting while an agent is at work', () => {
  it('section 4.4: does not lose the plan, and the goal finishes after a restart', async () => {
    const { proc, session, agents, restart } = await bootWithAgentAtWork('restart');
    await stop(proc, 'SIGTERM');
    killAgents(agents());
    const { url } = await restart();
    await waitForBoard(url, session.id, b => b.goal.status === 'completed');
    expect(fs.existsSync(path.join(session.worktree.path, 'a.txt'))).toBe(true);
  });

  it('stops the server when the desktop app that started it is killed', async () => {
    const app = `require('node:child_process').spawn(process.execPath, ${JSON.stringify(FROM_SOURCE)}, { stdio: 'inherit' }); setInterval(() => {}, 1000);`;
    const { proc, url } = await boot(['-e', app], 'killed-app', { SMITH_DESKTOP: '1' });
    await stop(proc, 'SIGKILL');
    let isUp = true;
    for (let i = 0; i < 80 && isUp; i++) {
      await new Promise(r => setTimeout(r, 100));
      isUp = await fetch(`${url}/health`).then(r => r.ok, () => false);
    }
    expect(isUp).toBe(false);
  });

  it('leaves no agent running, since nobody could see or stop it', async () => {
    const { proc, agents } = await bootWithAgentAtWork('quit');
    await stop(proc, 'SIGTERM');
    // An agent started during shutdown needs a moment to report its pid.
    await new Promise(r => setTimeout(r, 1000));
    const started = agents();
    expect({ started: started.length, survivors: killAgents(started).length }).toEqual({ started: 1, survivors: 0 });
    // Quitting is not the agent's failure, so its card must not come back as one.
    const boards = fs.readdirSync(path.join(dir, 'quit/store/boards')).filter(f => f.endsWith('.json'));
    const cards = boards.flatMap(f => Object.values<any>(JSON.parse(fs.readFileSync(path.join(dir, 'quit/store/boards', f), 'utf-8')).cards || {}));
    expect(cards.map(c => c.bounces)).toEqual([0]);
  });
});
