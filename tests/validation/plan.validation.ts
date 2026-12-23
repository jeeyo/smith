import { describe, expect, it } from 'vitest';
import { boardStore } from '../../src/server/board-store.ts';
import { scheduler } from '../../src/server/scheduler.ts';
import { sessionChat } from '../../src/server/session-chat.ts';
import { api, competent, createSession, makeRepo, runScript, Script, specText, task, until, untilCompleted, useServer } from './support.ts';

/** How work starts: with a finished plan, by planning together first, or with a plain question. */

useServer();

const TEAM = [
  { workerId: 'big-1', agentId: 'claude', model: 'opus', tier: 3 },
  { workerId: 'big-2', agentId: 'codex', model: 'sol', tier: 3 },
  { workerId: 'small', agentId: 'claude', model: 'haiku', tier: 1 }
];
const PLAN = specText([task('Greeting', 'hello.txt')]);
const say = (id: string, goal: string, extra: object = {}) => api('POST', `/sessions/${id}/goal`, { goal, ...extra });
const said = (id: string, kind: string) => sessionChat.history(id).filter(m => m.kind === kind);
const quiet = (id: string) => until(() => !scheduler.isBusy(id) && said(id, 'plan').length > 0, 'the planners finished');
const isPlanning = (prompt: string) => prompt.includes('## The shared draft');

/** Plans with `planner`; everything after the approval is done competently. */
const planWith = (planner: Script): Script => (peer, tool, request) => (isPlanning(request.prompt) ? planner(peer, tool, request) : competent(peer, tool, request));

describe('Planning together', () => {
  it('goes from a question to a clear plan to finished work', async () => {
    const speakers: string[] = [];
    let word = '';
    runScript(
      planWith(async (peer, tool, request) => {
        speakers.push(peer.id);
        if (request.prompt.includes('User: Say ahoy')) word = 'ahoy';
        if (request.prompt.includes('answer with the single word PASS. Otherwise')) return { ok: true, text: 'PASS' };
        if (peer.id === 'big-1') await tool('plan_write', { plan: PLAN, questions: word ? [] : ['Which greeting?'] });
        return { ok: true, text: `${peer.id} thinks so` };
      })
    );
    const session = await createSession(makeRepo(), TEAM);
    const board = boardStore.get(session.id);
    await say(session.id, 'I want a greeting', { mode: 'plan' });
    await quiet(session.id);
    expect(new Set(speakers)).toEqual(new Set(['big-1', 'big-2']));
    expect(said(session.id, 'plan')[0].content).toContain('1. Which greeting?');
    expect(said(session.id, 'reply').map(m => m.content)).toEqual(['big-1 thinks so', 'big-2 thinks so']);

    await say(session.id, 'Say ahoy');
    await until(() => said(session.id, 'plan').length === 2, 'the clear plan');
    expect(said(session.id, 'plan')[1].content).toContain('is ready; @big-1, @big-2 stand behind it');
    // Nothing is built before the user says so.
    expect(board.cards()).toEqual([]);
    expect(board.data.goal.status).toBe('idle');

    await say(session.id, 'Looks good, start implementing');
    await untilCompleted(board);
    expect(board.data.brainstorm).toBeUndefined();
    expect(board.data.goal.text).toBe('The feature');
    expect(board.cards().filter(c => c.kind === 'work').map(c => c.title)).toEqual(['Greeting']);
  });

  it('lets planners speak one at a time, each reading the last', async () => {
    let running = 0;
    const prompts: string[] = [];
    runScript(async (peer, _tool, request) => {
      expect(++running).toBe(1);
      prompts.push(request.prompt);
      await new Promise(r => setTimeout(r, 50));
      running--;
      return { ok: true, text: `View of ${peer.id}` };
    });
    const session = await createSession(makeRepo(), TEAM);
    await say(session.id, 'Think with me', { mode: 'plan' });
    await until(() => said(session.id, 'reply').length === 2, 'both views');
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain('@big-1: View of big-1');
  });

  it('keeps planners away from the board and refuses a plan that could not start', async () => {
    const results: any[] = [];
    runScript(async (peer, tool) => {
      if (peer.id !== 'big-1') return { ok: true, text: 'PASS' };
      results.push(await tool('card_create', { title: 'x', description: 'x', acceptance: ['x'], reason: 'x', planVersion: 0 }));
      results.push(await tool('plan_write', { plan: specText('{ not json') }));
      results.push(await tool('plan_write', { plan: PLAN }));
      return { ok: true, text: 'Written.' };
    });
    const session = await createSession(makeRepo(), TEAM);
    await say(session.id, 'Think with me', { mode: 'plan' });
    await quiet(session.id);
    expect(results.map(r => !!r.isError)).toEqual([true, true, false]);
    expect(results[1].message).toContain('not valid JSON');
    expect(boardStore.get(session.id).cards()).toEqual([]);
  });

  it('carries on with the others when a planner fails, and can be stopped', async () => {
    runScript(async peer => (peer.id === 'big-1' ? { ok: false, text: '', error: 'no such model' } : { ok: true, text: 'I would keep it small.' }));
    const session = await createSession(makeRepo(), TEAM);
    await say(session.id, 'Think with me', { mode: 'plan' });
    await until(() => said(session.id, 'reply').length === 1, 'the other view');
    expect(said(session.id, 'error').map(m => m.content)).toEqual(['@big-1 could not take part: no such model']);
    await api('POST', `/sessions/${session.id}/plan/stop`);
    expect(boardStore.get(session.id).data.brainstorm).toBeUndefined();
  });
});

it('Deleting a session starts no further turn while its folders are removed', async () => {
  let started = 0;
  runScript(async (_peer, _tool, request) => {
    started += 1;
    await new Promise(resolve => request.signal!.addEventListener('abort', resolve));
    throw new Error('aborted');
  });
  const session = await createSession(makeRepo(), TEAM);
  await say(session.id, 'Think with me', { mode: 'plan' });
  await until(() => started === 1, 'the first planner');
  await api('DELETE', `/sessions/${session.id}`);
  await new Promise(r => setTimeout(r, 300));
  expect(started).toBe(1);
});

describe('A finished plan', () => {
  it('dropped into the chat is worked at once', async () => {
    runScript(competent);
    const session = await createSession(makeRepo(), TEAM);
    const board = boardStore.get(session.id);
    await say(session.id, '', { file: { name: 'plan.md', text: PLAN } });
    await untilCompleted(board);
    expect(board.data.goal.text).toBe('The feature');
    expect(board.cards().some(c => c.kind === 'plan')).toBe(false);
  });

  it('can be the draft to think about instead', async () => {
    const drafts: string[] = [];
    runScript(async (_peer, _tool, request) => {
      drafts.push(request.prompt.split('## The shared draft')[1]);
      return { ok: true, text: 'PASS' };
    });
    const session = await createSession(makeRepo(), TEAM);
    await say(session.id, 'Any holes in this?', { mode: 'plan', file: { name: 'plan.md', text: PLAN } });
    await quiet(session.id);
    expect(drafts[0]).toContain('by the user');
    expect(drafts[0]).toContain('"Greeting"');
  });
});

describe('A plain question', () => {
  it('is answered by one of the strongest workers, without a goal or a plan', async () => {
    const asked: string[] = [];
    runScript(async (peer, _tool, request) => {
      asked.push(peer.id);
      expect(request.prompt).toContain('Reading, reviewing, running commands and explaining need no card');
      return { ok: true, text: 'Two problems found.' };
    });
    const session = await createSession(makeRepo(), TEAM);
    await say(session.id, 'Review the code in src', { mode: 'ask' });
    await until(() => said(session.id, 'reply').length > 0, 'an answer');
    await new Promise(r => setTimeout(r, 100));
    expect(asked).toEqual(['big-1']);
    expect(said(session.id, 'reply')[0].content).toBe('Two problems found.');
    expect(boardStore.get(session.id).data.goal.status).toBe('idle');
    expect(boardStore.get(session.id).data.brainstorm).toBeUndefined();
  });
});
