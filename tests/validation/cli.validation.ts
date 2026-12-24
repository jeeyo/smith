import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, TestContext, vi } from 'vitest';
import { getAgentAdapter } from '../../src/server/adapters/index.ts';
import { listCliTools } from '../../src/server/cli-tools.ts';
import { ModelDiscoveryEngine } from '../../src/server/model-discovery.ts';
import { config } from '../../src/server/config.ts';
import { runCli } from '../../src/server/process-utils.ts';
import { HarnessId } from '../../src/shared/board.ts';
import { issueTurnToken } from '../../src/server/mcp-server.ts';
import { scheduler } from '../../src/server/scheduler.ts';
import { startFakeModel } from './fixtures/fake-model.mjs';
import { HARNESSES, start, task, until, untilCompleted, useFakeClis, useServer } from './support.ts';

/**
 * The seam tests/team.test.ts replaces: Smith's real adapters start a real process, which
 * finds the board from what it was given and works a goal over MCP. See fixtures/fake-agent.mjs.
 */

const realBinaries = { ...config.agentBinaries };
useServer();
const fake = useFakeClis();
afterEach(() => {
  delete process.env.FAKE_AGENT_MODE;
  fake.reset();
});

describe('Each CLI can work a whole goal through its adapter', () => {
  it.each(HARNESSES)('%s', async harness => {
    const { board, session } = await start([task('Work', 'src/a.ts')], [{ agentId: harness, model: 'some/model' }]);
    await untilCompleted(board, 20_000);
    expect(fs.existsSync(path.join(session.worktree.path, 'src/a.ts'))).toBe(true);
    const runs = fake.runs();
    expect(runs.every(r => r.harness === harness && r.args.includes('some/model'))).toBe(true);
    expect(runs[0].prompt).toContain(`You are @${harness}-1`);
  });

  it('and four different CLIs can share one goal with reviews', async () => {
    const tasks = ['a', 'b', 'c', 'd'].map(n => task(n, `src/${n}.ts`));
    const { board } = await start(tasks, HARNESSES.map(agentId => ({ agentId, model: 'some/model' })), { reviewMode: 'thorough' });
    await untilCompleted(board, 25_000);
    for (const review of board.cards().filter(c => c.kind === 'review')) {
      expect(review.author).not.toBe(board.card(review.targetId!).author);
    }
    expect(new Set(fake.runs().map(r => r.harness)).size).toBeGreaterThan(1);
  });
});

describe('Section 7.1: a CLI that fails', () => {
  it('sends its worker away without penalising its card, with what it said', async () => {
    process.env.FAKE_AGENT_MODE = 'limit';
    const { board } = await start([task('Work', 'a.txt')], [{ agentId: 'claude', model: 'opus' }]);
    await until(() => !!board.data.goal.waitingReason || board.data.goal.status !== 'running', 'the limit was handled');
    expect(board.data.peers['claude-1'].status).toBe('removed');
    expect(board.data.goal.waitingReason).toContain("You've hit your usage limit");
    expect(board.cards()[0].bounces).toBe(0);
  });
});

describe('The installed CLIs accept the flags Smith passes', () => {
  const help: Record<HarnessId, string[]> = {
    claude: ['--help'],
    codex: ['exec', '--help'],
    opencode: ['run', '--help'],
    cursor: ['--help']
  };

  for (const harness of HARNESSES) it(harness, async ctx => {
    const real = await runCli(realBinaries[harness], help[harness], { timeoutMs: 20_000 });
    ctx.skip(!!real.spawnError, `${harness} is not installed`);
    const text = real.stdout + real.stderr;
    expect(real.code, text.slice(0, 500)).toBe(0);
    const { board } = await start([task('Work', 'a.txt')], [{ agentId: harness, model: 'some/model' }]);
    await until(() => fake.runs().length > 0, 'the adapter started the CLI');
    board.pause('checked');
    const flags = fake.runs()[0].args.filter(a => /^--?[a-z][a-z-]*$/.test(a));
    expect(flags.length).toBeGreaterThan(0);
    expect(flags.filter(f => !new RegExp(`(^|[\\s,])${f}(?![\\w-])`, 'm').test(text))).toEqual([]);
  });
});

/** What Smith reads from the real CLIs without a prompt, so it costs nothing. A new version may change it. */
describe('The installed CLIs still answer the questions Smith asks', () => {
  for (const harness of HARNESSES) it(harness, async ctx => {
    const fakes = config.agentBinaries;
    config.agentBinaries = { ...realBinaries };
    try {
      ctx.skip(!getAgentAdapter(harness).isInstalled(), `${harness} is not installed`);
      const engine = new ModelDiscoveryEngine();
      await engine.settled();
      expect(engine.getModels(harness).length, 'models').toBeGreaterThan(0);
      const [tools] = await listCliTools([harness], fs.mkdtempSync(path.join(os.tmpdir(), 'smith-tools-')), true);
      expect(tools.error, 'MCP servers and skills').toBeUndefined();
      // Claude Code lists its own commands with the user's skills and marks them.
      if (harness === 'claude') expect(tools.skills.map(s => s.id)).not.toContain('compact');
    } finally {
      config.agentBinaries = fakes;
    }
  }, 40_000);
});

/**
 * Whole turns of the real CLIs through the real adapters, with a script in the place of the model.
 * They get folders and a key of their own, so they reach neither the user's settings nor account.
 * The Cursor CLI cannot be pointed at another model provider.
 */
describe('The installed CLIs work a turn', () => {
  async function run(ctx: TestContext, harness: 'claude' | 'codex' | 'opencode', mode: 'work' | 'refuse') {
    const fakes = config.agentBinaries;
    config.agentBinaries = { ...realBinaries };
    const model = await startFakeModel(mode);
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'smith-home-'));
    const at = (name: string) => path.join(home, name);
    fs.mkdirSync(at('codex'));
    fs.writeFileSync(at('codex/config.toml'), `model_provider = "fake"\n[model_providers.fake]\nname = "fake"\nbase_url = "${model.url}/v1"\nwire_api = "responses"\n`);
    fs.mkdirSync(at('config/opencode'), { recursive: true });
    fs.writeFileSync(at('config/opencode/opencode.json'), JSON.stringify({ provider: { fake: { npm: '@ai-sdk/openai-compatible', name: 'Fake', options: { baseURL: `${model.url}/v1`, apiKey: 'test' }, models: { m: { name: 'M' } } } } }));
    vi.stubEnv('ANTHROPIC_BASE_URL', model.url);
    vi.stubEnv('ANTHROPIC_API_KEY', 'test');
    vi.stubEnv('CLAUDE_CONFIG_DIR', at('claude'));
    vi.stubEnv('CODEX_HOME', at('codex'));
    vi.stubEnv('XDG_CONFIG_HOME', at('config'));
    vi.stubEnv('XDG_DATA_HOME', at('data'));
    vi.stubEnv('XDG_STATE_HOME', at('state'));
    const stop = new AbortController();
    const seen: Array<{ text?: string; problem?: boolean }> = [];
    try {
      ctx.skip(!getAgentAdapter(harness).isInstalled(), `${harness} is not installed`);
      const result = await getAgentAdapter(harness).runTurn({
        prompt: 'Use the board.', cwd: home, model: { claude: 'sonnet', codex: 'a-model', opencode: 'fake/m' }[harness],
        mcp: { url: scheduler.mcpUrl, token: issueTurnToken({ sessionId: 'none', peerId: 'p' }) },
        signal: AbortSignal.any([stop.signal, AbortSignal.timeout(30_000)]),
        onActivity: a => {
          seen.push(a);
          if (mode === 'refuse' && a.problem && /overloaded/i.test(a.text || '')) stop.abort();
        }
      });
      return { result, seen };
    } finally {
      vi.unstubAllEnvs();
      model.close();
      config.agentBinaries = fakes;
      fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
    }
  }

  for (const harness of ['claude', 'codex', 'opencode'] as const) {
    it(`${harness}, and Smith reads its steps and its answer`, async ctx => {
      const { result, seen } = await run(ctx, harness, 'work');
      expect(result).toMatchObject({ ok: true, text: 'All done.' });
      // OpenCode offers the tools of MCP servers in a way the script does not know.
      if (harness === 'opencode') return;
      expect(seen.map(a => a.text)).toContain('Read the board');
      expect(result.usage?.outputTokens).toBeGreaterThan(0);
    }, 40_000);

    it(`${harness}, and Smith hears that its model does not answer`, async ctx => {
      const { seen } = await run(ctx, harness, 'refuse');
      expect(seen.some(a => a.problem && /overloaded/i.test(a.text || ''))).toBe(true);
    }, 40_000);
  }
});
