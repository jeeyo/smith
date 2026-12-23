import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, expect } from 'vitest';
import { app, server } from '../../src/server/index.ts';
import { agentHealthEngine } from '../../src/server/agent-health.ts';
import { Board } from '../../src/server/board.ts';
import { boardStore } from '../../src/server/board-store.ts';
import { config } from '../../src/server/config.ts';
import { scheduler, TurnRunner } from '../../src/server/scheduler.ts';
import { TurnRequest, TurnResult } from '../../src/server/adapters/index.ts';
import { HarnessId, Peer } from '../../src/shared/board.ts';
import { Session } from '../../src/shared/types.ts';

export { app };
export const HARNESSES: HarnessId[] = ['claude', 'codex', 'opencode', 'cursor'];
export const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'smith-validation-'));
// OpenCode records the folders it runs in; keep the test ones out of the user's history.
process.env.XDG_DATA_HOME = path.join(scratch, 'opencode-data');
process.env.XDG_STATE_HOME = path.join(scratch, 'opencode-state');
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
export const realTurnRunner: TurnRunner = scheduler.turnRunner;

let baseUrl = '';
const sessions: string[] = [];

export function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@local', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'pipe' }).toString();
}

export function write(root: string, file: string, text: string) {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), text);
}

export interface SpecTask {
  id?: string;
  title: string;
  acceptance?: string[];
  fileScope?: string[];
  dependsOn?: string[];
  minTier?: number;
}

export const task = (title: string, file: string, extra: Partial<SpecTask> = {}): SpecTask => ({
  title,
  acceptance: [`${title} is done`],
  fileScope: [file],
  ...extra
});

export function specText(tasks: unknown, verify = ['npm test']): string {
  const block = typeof tasks === 'string' ? tasks : JSON.stringify({ verify, tasks });
  return `# The feature\n\nBuild it.\n\n\`\`\`smith-tasks\n${block}\n\`\`\`\n`;
}

let repos = 0;
/** A repository as a user has it. Unlike tests/team.test.ts it does not ignore .worktrees/. */
export function makeRepo(files: Record<string, string> = {}): string {
  const repo = path.join(scratch, `repo-${++repos}`);
  fs.mkdirSync(repo);
  git(repo, 'init', '-b', 'main');
  for (const [file, text] of Object.entries({ 'README.md': '# test\n', ...files })) write(repo, file, text);
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'base');
  return repo;
}

export async function api(method: string, url: string, body?: unknown): Promise<any> {
  const res = await fetch(`${baseUrl}/api/v1${url}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const json = await res.json();
  expect(res.ok, `${method} ${url}: ${JSON.stringify(json)}`).toBe(true);
  return json;
}

export async function createSession(repo: string, agents: object[], reviewMode = 'fast'): Promise<Session> {
  const session = await api('POST', '/sessions', { name: 'Validation', repoPath: repo, agents, reviewMode });
  sessions.push(session.id);
  return session;
}

/** Creates a session for a spec and starts its goal. */
export async function start(tasks: unknown, agents: object[], opts: { reviewMode?: string; files?: Record<string, string>; verify?: string[] } = {}) {
  const repo = makeRepo({ ...opts.files, 'docs/spec.md': specText(tasks, opts.verify) });
  const session = await createSession(repo, agents, opts.reviewMode);
  const board = boardStore.get(session.id);
  const reply = await api('POST', `/sessions/${session.id}/goal`, { goal: 'docs/spec.md' });
  return { repo, session, board, reply: reply.message.content as string };
}

export type Tool = (name: string, args?: Record<string, unknown>) => Promise<any>;
export type Script = (peer: Peer, tool: Tool, request: TurnRequest) => Promise<TurnResult | void>;

/** Replaces the agent CLIs with a script that uses the board over HTTP, as they do. */
export function runScript(script: Script) {
  scheduler.turnRunner = async (peer, request) => {
    const tool: Tool = async (name, args = {}) => {
      const res = await fetch(request.mcp.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${request.mcp.token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
      });
      const { result } = (await res.json()) as any;
      return { ...JSON.parse(result.content[0].text), isError: result.isError };
    };
    return (await script(peer, tool, request)) || { ok: true, text: 'done' };
  };
}

/** Takes the card the peer holds, or one it may claim: the first, unless `pick` chooses. */
export async function take(tool: Tool, pick = (claimable: string[]): string | undefined => claimable[0]) {
  const state = await tool('board_read');
  const held = state.yourCards[0];
  const id = held || pick(state.claimable);
  if (!id) return null;
  const taken = held ? await tool('board_read', { cardId: held }) : await tool('card_claim', { cardId: id });
  return taken.card ? { ...taken.card, planVersion: state.planVersion } : null;
}

/** Finishes a card the way a competent worker would. */
export async function finishCard(tool: Tool, card: any) {
  if (card.kind === 'review') return tool('review_verdict', { cardId: card.id, pass: true, findings: 'Read the diff.' });
  if (card.kind === 'verify') return tool('card_submit', { cardId: card.id, summary: 'npm test exit 0', passed: true });
  for (const file of card.fileScope) write(card.worktreePath, file, `// ${card.title}\n`);
  return tool('card_submit', { cardId: card.id, summary: `Wrote ${card.fileScope.join(', ')}` });
}

export const competent: Script = async (_peer, tool) => {
  const card = await take(tool);
  if (card) await finishCard(tool, card);
};

export async function until(check: () => boolean, label: string, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for: ${label}`);
    await new Promise(r => setTimeout(r, 15));
  }
}

/** Like until, but says what the board looked like when the goal did not finish. */
export async function untilCompleted(board: Board, timeoutMs = 10_000) {
  await until(() => board.data.goal.status === 'completed', 'goal completed', timeoutMs).catch(err => {
    const goal = board.data.goal;
    const cards = board.cards().map(c => {
      const last = c.thread.at(-1);
      return `  ${c.id} [${c.state} ${c.kind}] ${c.title}${last ? ` (${last.text.slice(0, 200)})` : ''}`;
    });
    throw new Error(`${err.message}\ngoal: ${goal.status} ${goal.pauseReason || goal.waitingReason || '(no reason given)'}\n${cards.join('\n')}`);
  });
}

export function setReady(harness: HarnessId, ready = true) {
  agentHealthEngine.setStatus(harness, {
    agentId: harness,
    name: harness,
    installed: true,
    authenticated: ready,
    status: ready ? 'ready' : 'not_logged_in',
    message: ready ? 'ok' : 'Please run /login',
    lastCheckedAt: Date.now()
  });
}

/** Points every harness at the fake CLI and returns what it was started with. */
export function useFakeClis() {
  const log = path.join(scratch, 'fake-agent.jsonl');
  const script = path.resolve(import.meta.dirname, 'fixtures/fake-agent.mjs');
  for (const harness of HARNESSES) {
    const bin = path.join(scratch, `fake-${harness}`);
    fs.writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${script}" ${harness} "$@"\n`, { mode: 0o755 });
    config.agentBinaries[harness] = bin;
  }
  process.env.FAKE_AGENT_LOG = log;
  scheduler.turnRunner = realTurnRunner;
  return {
    binary: (harness: HarnessId) => path.join(scratch, `fake-${harness}`),
    runs: (): Array<{ harness: HarnessId; args: string[]; cwd: string; prompt: string }> =>
      fs.existsSync(log) ? fs.readFileSync(log, 'utf-8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : [],
    reset: () => fs.rmSync(log, { force: true })
  };
}

/** Runs the server for a validation file. Call once at its top level. */
export function useServer() {
  beforeAll(async () => {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    scheduler.mcpUrl = `${baseUrl}/mcp/board`;
    // The startup probe of the real CLIs must not overwrite the statuses set below.
    await agentHealthEngine.probeAll();
    scheduler.start();
  });
  beforeEach(() => {
    // A goal left running by an earlier test must not be served by this test's script.
    for (const id of sessions.filter(s => boardStore.has(s))) {
      boardStore.get(id).pause('test finished');
      // A turn still being prepared would otherwise run with the next test's script.
      scheduler.forget(id);
    }
    for (const harness of HARNESSES) setReady(harness);
  });
  afterAll(async () => {
    for (const id of sessions.filter(s => boardStore.has(s))) {
      boardStore.get(id).pause('suite finished');
      scheduler.forget(id);
    }
    scheduler.stop();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
}
