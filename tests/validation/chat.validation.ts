import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { boardStore } from '../../src/server/board-store.ts';
import { conversationGrep } from '../../src/server/conversation.ts';
import { scheduler } from '../../src/server/scheduler.ts';
import { sessionChat } from '../../src/server/session-chat.ts';
import { sessionStore } from '../../src/server/session-store.ts';
import { GoalChatMessage } from '../../src/shared/types.ts';
import { api, app, competent, createSession, makeRepo, runScript, setReady, specText, start, take, task, until, untilCompleted, useServer } from './support.ts';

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

  it('is given a long earlier answer whole, also after a restart, and is told when something is left out', async () => {
    const review = `${'A finding with its cause and fix.\n'.repeat(150)}The last finding.`;
    const prompts: string[] = [];
    runScript(async (_peer, _tool, request) => {
      prompts.push(request.prompt);
      return { ok: true, text: prompts.length === 1 ? review : 'x'.repeat(40_000) };
    });
    const session = await createSession(makeRepo(), [TWO[0]]);
    await say(session.id, '@claude-1 review this branch');
    await answers(session.id);
    // Drops what is in memory, so the conversation is read from disk as after a restart.
    sessionChat.forget(session.id);
    await say(session.id, '@claude-1 fix them all');
    await answers(session.id, 2);
    expect(prompts[1]).toContain(review);
    expect(prompts[1]).not.toMatch(/left out|cut here/);
    expect(prompts[1]).toContain('without tagging a worker');

    await say(session.id, '@claude-1 and now?');
    await answers(session.id, 3);
    expect(prompts[2]).toContain('[cut here: conversation_read with id 4 has all 40000 characters]');
    // One long message does not push out what was said before it.
    expect(prompts[2]).toContain(review);
    expect(prompts[2].length).toBeLessThan(40_000);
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

describe('The conversation is one room', () => {
  const post = (id: string, content: string, extra: Partial<GoalChatMessage> = {}) => sessionChat.post(id, { sender: 'user', kind: 'message', content, ...extra });

  it('is shown to every worker that takes a card, but not to a reviewer', async () => {
    const prompts: Array<{ peer: string; review: boolean; prompt: string }> = [];
    runScript(async (peer, tool, request) => {
      if (request.prompt.includes('Answer the user now')) return { ok: true, text: 'FINDING-ONE is a bug.' };
      prompts.push({ peer: peer.id, review: /Card c\d+ \(review/.test(request.prompt), prompt: request.prompt });
      return competent(peer, tool, request);
    });
    const session = await createSession(makeRepo({ 'docs/spec.md': specText([task('Fix', 'a.txt')]) }), TWO, 'thorough');
    await say(session.id, '@claude-1 review this branch');
    await answers(session.id);
    await say(session.id, 'docs/spec.md');
    await untilCompleted(boardStore.get(session.id));

    const reviews = prompts.filter(p => p.review);
    expect(reviews.length).toBeGreaterThan(0);
    for (const { peer, prompt } of reviews) if (peer !== 'claude-1') expect(prompt).not.toContain('FINDING-ONE');
    const others = prompts.filter(p => !p.review);
    expect(others.length).toBeGreaterThan(0);
    for (const { prompt } of others) {
      expect(prompt).toContain('[2, answers 1] @claude-1: FINDING-ONE is a bug.');
      expect(prompt).toContain('This is background.');
    }
  });

  it('can be paged, searched and read in full by any worker, also while a goal is planned', async () => {
    const session = await createSession(makeRepo(), TWO);
    const asked = post(session.id, 'Look at the rates', { to: ['claude-1'] });
    post(session.id, 'Unrelated');
    const long = `${'a'.repeat(5000)} The FX outage erases it. ${'b'.repeat(20_000)}`;
    post(session.id, long, { sender: 'agent', kind: 'reply', peer: 'claude-1', replyTo: [asked.id] });
    post(session.id, 'fix (them');

    const seen: Record<string, any> = {};
    runScript(async (_peer, tool) => {
      seen.tail = await tool('conversation_tail', { count: 2, before: 4 });
      seen.grep = await tool('conversation_grep', { pattern: 'fx OUTAGE' });
      seen.either = await tool('conversation_grep', { pattern: 'unrelated|(them' });
      seen.none = await tool('conversation_grep', { pattern: 'nowhere' });
      seen.empty = await tool('conversation_grep', { pattern: ' ' });
      seen.read = await tool('conversation_read', { id: 3 });
      seen.rest = await tool('conversation_read', { id: 3, start: seen.read.continueAt });
      seen.missing = await tool('conversation_read', { id: 99 });
      return { ok: true, text: 'PASS' };
    });
    await api('POST', `/sessions/${session.id}/goal`, { goal: 'Think it through', mode: 'plan' });
    await until(() => !!seen.missing, 'the tools to be used');

    expect(seen.tail.messages.map((m: any) => m.id)).toEqual([2, 3]);
    expect(seen.tail.olderMessages).toBe(1);
    expect(seen.tail.messages[1]).toMatchObject({ from: '@claude-1', answers: [1], fullLength: long.length });

    // The match, its neighbours, and the question it answers although that is not next to it.
    expect(seen.grep.messages.map((m: any) => m.id)).toEqual([1, 2, 3, 4]);
    expect(seen.grep.messages.filter((m: any) => m.match).map((m: any) => m.id)).toEqual([3]);
    expect(seen.grep.messages[2].text).toContain('The FX outage erases it.');
    expect(seen.grep.messages[2].text.length).toBeLessThan(310);
    expect(seen.either.matches).toBe(2);
    expect(seen.none).toMatchObject({ matches: 0, messages: [] });
    expect(seen.empty).toMatchObject({ isError: true, error: 'invalid' });

    const whole = seen.read.message.text.replace(/…$/, '') + seen.rest.message.text.replace(/^…/, '');
    expect(whole).toBe(long);
    expect(seen.rest.continueAt).toBeUndefined();
    expect(seen.read.around.map((m: any) => m.id)).toEqual([2, 4]);
    expect(seen.missing).toMatchObject({ isError: true, error: 'not_found' });
  });

  it('reports the newest matches when there are many, and how to reach the others', async () => {
    const session = await createSession(makeRepo(), [TWO[0]]);
    for (let i = 1; i <= 25; i++) post(session.id, `rate ${i}`);
    const first = conversationGrep(session.id, { pattern: 'rate' });
    expect(first).toMatchObject({ matches: 10, olderMatches: 15 });
    expect(first.messages.filter(m => 'match' in m).map(m => m.id)[0]).toBe(16);
    expect(conversationGrep(session.id, { pattern: 'rate', before: 16 })).toMatchObject({ matches: 10, olderMatches: 5 });
  });
});

describe('Exporting the conversation', () => {
  it('sends every message whole, as a JSON file named after the session', async () => {
    const session = await createSession(makeRepo(), [TWO[0]]);
    sessionStore.get(session.id)!.name = 'Fix: a/b "ü"';
    const long = 'x'.repeat(50_000);
    sessionChat.post(session.id, { sender: 'user', kind: 'message', content: 'Hello' });
    sessionChat.post(session.id, { sender: 'agent', kind: 'reply', peer: 'claude-1', content: long });
    const { status, headers, text } = await request(app).get(`/api/v1/sessions/${session.id}/chat?download=1`).buffer(true);
    expect(status).toBe(200);
    expect(headers['content-type']).toContain('application/json');
    expect(headers['content-disposition']).toMatch(/^attachment; /);
    expect(decodeURIComponent(headers['content-disposition'])).toContain("filename*=UTF-8''Fix- a-b -ü--conversation.json");
    const file = JSON.parse(text);
    expect(file).toMatchObject({ sessionId: session.id, branch: session.worktree.branch, count: 2 });
    expect(file.messages.map((m: GoalChatMessage) => m.content)).toEqual(['Hello', long]);
  });
});
