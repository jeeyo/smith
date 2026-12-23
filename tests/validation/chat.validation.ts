import { describe, expect, it } from 'vitest';
import { boardStore } from '../../src/server/board-store.ts';
import { scheduler } from '../../src/server/scheduler.ts';
import { sessionChat } from '../../src/server/session-chat.ts';
import { GoalChatMessage } from '../../src/shared/types.ts';
import { api, competent, createSession, makeRepo, runScript, setReady, start, take, task, until, untilCompleted, useServer } from './support.ts';

/** The user tags a worker by name in the conversation, and that worker answers there. */

useServer();
const TWO = [{ agentId: 'claude', model: 'opus' }, { agentId: 'opencode', model: 'local/m' }];

const say = (sessionId: string, goal: string) => api('POST', `/sessions/${sessionId}/goal`, { goal });
const settled = (sessionId: string) => sessionChat.history(sessionId).filter(m => m.replyTo);
async function answers(sessionId: string, count = 1): Promise<GoalChatMessage[]> {
  await until(() => settled(sessionId).length >= count, `${count} answer(s)`, 4000);
  return settled(sessionId);
}

describe('Tagging a worker', () => {
  it('gets an answer from that worker only, before any goal exists, and starts no work', async () => {
    const asked: string[] = [];
    runScript(async (peer, _tool, request) => {
      asked.push(peer.id);
      expect(request.prompt).toContain('User: Hey @opencode-1, which test runner is this?');
      return { ok: true, text: 'Vitest.' };
    });
    const session = await createSession(makeRepo(), TWO);
    await say(session.id, 'Hey @opencode-1, which test runner is this?');
    expect(await answers(session.id)).toMatchObject([{ sender: 'agent', peer: 'opencode-1', content: 'Vitest.' }]);
    expect(asked).toEqual(['opencode-1']);
    expect(boardStore.get(session.id).data.goal.status).toBe('idle');
    expect(boardStore.get(session.id).cards()).toEqual([]);
  });

  it('reaches every worker tagged in one message', async () => {
    runScript(async peer => ({ ok: true, text: `I am ${peer.id}` }));
    const session = await createSession(makeRepo(), TWO);
    await say(session.id, '@claude-1 @OpenCode-1 introduce yourselves');
    expect((await answers(session.id, 2)).map(m => m.content).sort()).toEqual(['I am claude-1', 'I am opencode-1']);
  });

  it('is remembered in the next answer and in later work', async () => {
    const prompts: string[] = [];
    runScript(async (peer, tool, request) => {
      prompts.push(request.prompt);
      if (request.prompt.includes('Answer the user now')) return { ok: true, text: 'Tabs, understood.' };
      return competent(peer, tool, request);
    });
    const session = await createSession(makeRepo(), [TWO[0]]);
    await say(session.id, '@claude-1 always indent with tabs');
    await answers(session.id);
    await say(session.id, '@claude-1 what did I ask?');
    await answers(session.id, 2);
    expect(prompts[1]).toContain('@claude-1: Tabs, understood.');
    await say(session.id, 'Build it');
    await until(() => prompts.length > 2, 'a work turn');
    boardStore.get(session.id).pause('checked');
    expect(prompts[2]).toContain('User: @claude-1 always indent with tabs');
  });

  it('waits for a busy worker, says so, and leaves its card alone', async () => {
    let release = () => {};
    const released = new Promise<void>(resolve => (release = resolve));
    let working = false;
    runScript(async (peer, tool, request) => {
      if (request.prompt.includes('Answer the user now')) return { ok: true, text: 'Nearly done.' };
      if (!working) {
        await take(tool);
        working = true;
        await released;
        return;
      }
      return competent(peer, tool, request);
    });
    const { board, session } = await start([task('One', 'a.txt')], [TWO[0]]);
    await until(() => working, 'the card to be claimed');
    await say(session.id, '@claude-1 how is it going?');
    expect(sessionChat.history(session.id).at(-1)?.content).toContain('working on c1');
    expect(settled(session.id)).toEqual([]);
    release();
    expect(await answers(session.id)).toMatchObject([{ content: 'Nearly done.' }]);
    await untilCompleted(board);
    expect(board.card('c1').bounces).toBe(0);
  });

  it('works while the goal is paused, without resuming it', async () => {
    runScript(async () => ({ ok: true, text: 'Here.' }));
    const { board, session } = await start([task('One', 'a.txt')], [TWO[0]]);
    board.pause('by the user');
    await say(session.id, '@claude-1 are you there?');
    await answers(session.id);
    expect(board.data.goal.status).toBe('paused');
    expect(board.cards()).toHaveLength(1);
  });

  it.each([
    ['has no CLI that starts', () => setReady('claude', false), 'did not start'],
    ['fails', () => {}, 'it broke']
  ])('says so once when the worker %s', async (_label, prepare, reason) => {
    let turns = 0;
    runScript(async () => {
      turns++;
      return { ok: false, text: '', error: 'it broke' };
    });
    const session = await createSession(makeRepo(), [TWO[0]]);
    prepare();
    await say(session.id, '@claude-1 hello');
    const [notice] = await answers(session.id);
    expect(notice).toMatchObject({ sender: 'board', kind: 'error', peer: 'claude-1' });
    expect(notice.content).toContain(reason);
    scheduler.poke(session.id);
    await new Promise(r => setTimeout(r, 200));
    expect(turns).toBeLessThanOrEqual(1);
    expect(settled(session.id)).toHaveLength(1);
  });

  it('does not turn a misspelt name into work', async () => {
    let turns = 0;
    runScript(async () => void turns++);
    const session = await createSession(makeRepo(), TWO);
    const { message } = await say(session.id, '@cluade-1 how is it going?');
    expect(message.content).toContain('@claude-1');
    expect(boardStore.get(session.id).data.goal.status).toBe('idle');
    expect(turns).toBe(0);
  });
});
