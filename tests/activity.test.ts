import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { describeTurn } from '../src/client/components/TurnStatus.tsx';
import { brief, describeTool } from '../src/server/adapters/activity.ts';
import { getAgentAdapter } from '../src/server/adapters/index.ts';
import { config } from '../src/server/config.ts';
import { HarnessId, TurnRecord } from '../src/shared/board.ts';

/** What the user is told about a running turn, from the event streams the CLIs print. */

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smith-activity-'));
const binaries = { ...config.agentBinaries };
afterAll(() => { config.agentBinaries = binaries; fs.rmSync(dir, { recursive: true, force: true }); });

let seen: Array<{ text?: string; problem?: boolean }>;
beforeEach(() => { seen = []; });

/** Runs a turn on a CLI that prints these lines. */
async function run(harness: HarnessId, stdout: Array<object | string>, { stderr = '', code = 0 } = {}) {
  const bin = path.join(dir, harness);
  const lines = stdout.map(l => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n');
  fs.writeFileSync(bin, `#!${process.execPath}\nif (process.argv.includes('--version')) { console.log('2.5.1'); process.exit(0); }\nprocess.stderr.write(${JSON.stringify(stderr)});\nprocess.stdout.write(${JSON.stringify(lines)});\nprocess.exitCode = ${code};\n`, { mode: 0o755 });
  config.agentBinaries = { ...config.agentBinaries, [harness]: bin };
  return getAgentAdapter(harness).runTurn({ prompt: 'go', cwd: dir, model: 'm', mcp: { url: 'http://127.0.0.1:1', token: 't' }, onActivity: a => seen.push(a) });
}
const texts = () => seen.map(a => a.text).filter(Boolean);
const text = (t: string) => ({ type: 'text', part: { type: 'text', text: t } });
const tool = (name: string, input: object) => ({ type: 'tool_use', part: { type: 'tool', tool: name, state: { status: 'completed', input } } });
const retry = { type: 'retry', attempt: 3, error: { type: 'provider.transport', message: 'ECONNREFUSED: Unable to connect.' } };

describe('OpenCode', () => {
  it('reports its steps, and answers with what follows the last one', async () => {
    const result = await run('opencode', [{ type: 'step_start' }, text('Checking first.'), tool('read', { path: 'a.txt' }), tool('board_card_claim', { cardId: 'c1' }), text('It is teal.'), text('PASS')]);
    expect(result).toMatchObject({ ok: true, text: 'It is teal.\n\nPASS' });
    expect(texts()).toEqual(['Checking first.', 'Read a.txt', 'Claim c1', 'It is teal.', 'PASS']);
    expect(seen[0]).toEqual({});
  });

  it('keeps its last words when it ends on a tool', async () => {
    expect((await run('opencode', [text('Handing in.'), tool('board_card_submit', { cardId: 'c1' })])).text).toBe('Handing in.');
  });

  it('says at once that the model does not answer, and why', async () => {
    await run('opencode', [retry, text('Back.')]);
    expect(seen[0]).toEqual({ text: 'The model does not answer: ECONNREFUSED: Unable to connect. (attempt 3)', problem: true });
  });

  it('fails with the error it reports, whatever its exit code', async () => {
    const error = { type: 'error', error: { name: 'UnknownError', data: { message: 'Model unavailable: x' } } };
    for (const code of [0, 1]) expect(await run('opencode', [error], { code })).toMatchObject({ ok: false, error: 'Model unavailable: x' });
    expect(await run('opencode', [], { stderr: 'Error: broken', code: 1 })).toMatchObject({ ok: false, error: 'Error: broken' });
  });
});

describe('Claude Code', () => {
  const said = (...content: object[]) => ({ type: 'assistant', message: { content } });

  it('reports its steps and signs of life, and answers with its result', async () => {
    const result = await run('claude', [
      { type: 'system', subtype: 'init' },
      { type: 'system', subtype: 'api_retry', attempt: 2, error_status: 529, error: 'overloaded' },
      { type: 'stream_event', event: { type: 'content_block_delta' } },
      said({ type: 'text', text: 'Looking\nnow' }, { type: 'tool_use', name: 'Bash', input: { command: 'npm test' } }),
      { type: 'user', message: { content: [] } },
      { type: 'result', is_error: false, result: 'Done', usage: { input_tokens: 3, output_tokens: 2 } }
    ]);
    expect(result).toMatchObject({ ok: true, text: 'Done', usage: { inputTokens: 3, outputTokens: 2 } });
    expect(texts()).toEqual(['The model does not answer: 529 overloaded (attempt 2)', 'Looking', 'Run npm test']);
    expect(seen.filter(a => !a.text)).toHaveLength(2);
  });

  it('passes on what the CLI said when it failed', async () => {
    const result = await run('claude', [{ type: 'result', is_error: true, result: "You've hit your session limit · resets 3pm" }], { code: 1 });
    expect(result).toMatchObject({ ok: false, error: "You've hit your session limit · resets 3pm" });
  });
});

describe('Codex', () => {
  const item = (type: string, more: object) => ({ type: 'item.started', item: { id: 'i', type, ...more } });

  it('reports its steps and usage, and answers with its last message', async () => {
    const result = await run('codex', [
      { type: 'thread.started', thread_id: 't' },
      item('reasoning', { text: 'hm' }),
      item('agent_message', { text: 'Looking' }),
      item('command_execution', { command: "/bin/zsh -lc 'npm test'" }),
      item('file_change', { changes: [{ path: path.join(dir, 'a.txt'), kind: 'add' }] }),
      item('mcp_tool_call', { server: 'board', tool: 'card_claim', arguments: { cardId: 'c1' } }),
      item('todo_list', { items: [] }),
      item('agent_message', { text: 'Done' }),
      { type: 'turn.completed', usage: { input_tokens: 40, cached_input_tokens: 16, cache_write_input_tokens: 4, output_tokens: 20, reasoning_output_tokens: 5 } }
    ]);
    expect(result).toEqual({ ok: true, text: 'Done', usage: { inputTokens: 20, outputTokens: 20, cachedTokens: 20, reasoningTokens: 5, totalTokens: 60 } });
    expect(texts()).toEqual(['Thinking', 'Looking', 'Run npm test', 'Edit a.txt', 'Claim c1', 'Done']);
  });

  it('says that the model does not answer, and fails with what it said', async () => {
    const result = await run('codex', [{ type: 'error', message: 'Reconnecting... 1/5' }, { type: 'turn.failed', error: { message: 'overloaded' } }], { stderr: 'Reading additional input', code: 1 });
    expect(seen).toEqual([{ text: 'Reconnecting... 1/5', problem: true }]);
    expect(result).toEqual({ ok: false, text: expect.any(String), error: 'overloaded' });
    expect(await run('codex', [], { stderr: 'Error: broken', code: 1 })).toMatchObject({ ok: false, error: 'Error: broken' });
  });
});

it('The Cursor CLI reports its steps too', async () => {
  const result = await run('cursor', [
    { type: 'tool_call', subtype: 'started', tool_call: { shellToolCall: { args: { command: 'ls' } } } },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Fine' }] } },
    { type: 'result', is_error: false, result: 'Fine' }
  ]);
  expect(result.text).toBe('Fine');
  expect(texts()).toEqual(['Run ls', 'Fine']);
});

it('describes tools by what they are given', () => {
  const at = (name: string, input: unknown) => describeTool(name, input, '/repo');
  expect(at('Edit', { file_path: '/repo/src/a.ts' })).toBe('Edit src/a.ts');
  expect(at('read', { filePath: '/etc/hosts' })).toBe('Read /etc/hosts');
  expect(at('Grep', { pattern: 'foo', path: 'src' })).toBe('Search for foo');
  expect(at('mcp__board__board_read', {})).toBe('Read the board');
  expect(at('mcp__board__conversation_grep', { pattern: 'rate' })).toBe('Search the conversation');
  expect(at('mcp__plugin_x__draw', null)).toBe('Use draw');
  expect(brief(`\n ${'x'.repeat(200)}\nmore`)).toHaveLength(140);
});

it('a turn worries once it has been quiet for two minutes, or reports a problem', () => {
  const turn: TurnRecord = { id: 't1', sessionId: 's', peer: 'a', harness: 'claude', model: 'm', reason: 'continue', cardId: 'c1', startedAt: 0 };
  expect(describeTurn(turn, 90_000)).toEqual({ purpose: 'working on c1 · 1m 30s', detail: 'Waiting for the model', worrying: false });
  expect(describeTurn(turn, 120_000)).toMatchObject({ detail: 'No sign of life for 2m 0s. Its model has not answered yet.', worrying: true });
  const active = { ...turn, activity: { text: 'Run npm test', at: 100_000 } };
  expect(describeTurn(active, 130_000)).toMatchObject({ detail: 'Run npm test', worrying: false });
  expect(describeTurn(active, 230_000).detail).toBe('No sign of life for 2m 10s. Last: Run npm test');
  expect(describeTurn({ ...active, activity: { ...active.activity, problem: true } }, 101_000).worrying).toBe(true);
});
