import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { boardStore } from '../../src/server/board-store.ts';
import { scheduler } from '../../src/server/scheduler.ts';
import { sessionChat } from '../../src/server/session-chat.ts';
import { TurnRecord } from '../../src/shared/board.ts';
import { api, createSession, makeRepo, realTurnRunner, start, task, until, untilCompleted, useServer } from './support.ts';

/**
 * Real agents work a tiny goal in a temporary repository, and answer the user. This is the check the design doc lists as rarely done
 * (section 15, "Few runs with real agents"). It runs agents without permission prompts and may spend
 * subscription usage, so it only runs when asked for:
 *
 *   SMITH_LIVE=opencode SMITH_LIVE_MODEL=llama/muse-glimmer-1.5_30b npm run test:validation -- live.validation
 *
 * Each test deletes its session and repository. OpenCode keeps its own history in a temporary
 * folder, so the runs do not show up in yours.
 */
const harness = process.env.SMITH_LIVE;
const model = process.env.SMITH_LIVE_MODEL || 'haiku';
const TIMEOUT = 900_000;

useServer();

describe.skipIf(!harness)('Real agents', () => {
  const team = [{ agentId: harness, model }, { agentId: harness, model }];
  const created: Array<{ id: string; repo: string }> = [];
  let turns: TurnRecord[] = [];
  const record = (turn: TurnRecord) => void turns.push(turn);

  // A local model server often serves one request at a time, so two agents would wait for each other
  // while their time limits run. Each turn's limit starts when it gets its place in this queue.
  let queue: Promise<unknown> = Promise.resolve();
  beforeAll(() => {
    scheduler.on('turn:ended', record);
    scheduler.turnRunner = (peer, request) => {
      const turn = queue.then(() => {
        request.signal?.throwIfAborted();
        return realTurnRunner(peer, request);
      });
      queue = turn.catch(() => {});
      return turn;
    };
  });
  afterEach(async () => {
    for (const t of turns) console.log(`@${t.peer} ${t.reason} ${t.cardId || ''} ${t.outcome} ${Math.round((t.endedAt! - t.startedAt) / 1000)}s: ${(t.summary || '').replace(/\s+/g, ' ').slice(0, 160)}`);
    turns = [];
    for (const { id, repo } of created.splice(0)) {
      await api('DELETE', `/sessions/${id}`);
      fs.rmSync(repo, { recursive: true, force: true });
      expect(fs.existsSync(repo)).toBe(false);
    }
  });
  afterAll(() => {
    scheduler.off('turn:ended', record);
    scheduler.turnRunner = realTurnRunner;
  });

  it('finish a goal of two dependent cards', { timeout: TIMEOUT }, async () => {
    const { board, session, repo } = await start(
      [
        task('Write hello.txt', 'hello.txt', { id: 'hello', acceptance: ['hello.txt contains exactly the word hello'] }),
        task('Write shout.txt', 'shout.txt', { id: 'shout', dependsOn: ['hello'], acceptance: ['shout.txt contains the word from hello.txt in capital letters'] })
      ],
      team,
      { verify: ['cat hello.txt shout.txt'] }
    );
    created.push({ id: session.id, repo });
    await untilCompleted(board, TIMEOUT - 10_000);
    const read = (file: string) => fs.readFileSync(path.join(session.worktree.path, file), 'utf-8').trim();
    expect([read('hello.txt'), read('shout.txt')]).toEqual(['hello', 'HELLO']);
  });

  it('finish a goal although a teammate has a model name that does not exist', { timeout: TIMEOUT }, async () => {
    const { board, session, repo } = await start(
      [task('Write hello.txt', 'hello.txt', { acceptance: ['hello.txt contains exactly the word hello'] })],
      [{ agentId: harness, model: `${model}-does-not-exist` }, { agentId: harness, model }],
      { verify: ['cat hello.txt'], reviewMode: 'thorough' }
    );
    created.push({ id: session.id, repo });
    // The other worker does the card. In Thorough mode it then waits for a reviewer, or for the user.
    await until(() => !!board.data.goal.waitingForReview, 'the goal to wait for a reviewer', TIMEOUT / 2);
    expect(board.data.goal.waitingReason).toContain(`@${harness}-1 is away`);
    await api('POST', `/sessions/${session.id}/board/reviews/waive`);
    await untilCompleted(board, TIMEOUT / 2 - 10_000);
    const notices = sessionChat.history(session.id).filter(m => m.sender === 'board').map(m => m.content);
    console.log(notices.join('\n'));
    expect(notices.some(n => n.includes(`${model}-does-not-exist failed`))).toBe(true);
  });

  it('plan and finish a goal stated in plain words', { timeout: TIMEOUT }, async () => {
    const repo = makeRepo();
    const session = await createSession(repo, team);
    created.push({ id: session.id, repo });
    const board = boardStore.get(session.id);
    await api('POST', `/sessions/${session.id}/goal`, { goal: 'Create a file named café.txt that contains exactly the word bonjour. There is nothing else to do and there are no tests to run.' });
    await untilCompleted(board, TIMEOUT - 10_000);
    expect(board.cards().some(c => c.kind === 'work' && c.state === 'done')).toBe(true);
    expect(fs.readFileSync(path.join(session.worktree.path, 'café.txt'), 'utf-8').trim()).toBe('bonjour');
  });

  it('work out a plan with the user, then build it', { timeout: TIMEOUT }, async () => {
    const repo = makeRepo({ 'colours.txt': 'teal\n' });
    const session = await createSession(repo, team);
    created.push({ id: session.id, repo });
    const board = boardStore.get(session.id);
    const say = (goal: string) => api('POST', `/sessions/${session.id}/goal`, { goal, mode: 'plan' });
    const waitForPlan = (after: number) => until(() => sessionChat.history(session.id).slice(after).some(m => m.kind === 'plan'), 'a plan', TIMEOUT / 2);
    await say('I want a file greeting.txt holding one greeting word. There are no tests to run. I have not decided on the word, so ask me which one.');
    await until(() => !board.data.brainstorm || (Object.keys(board.data.brainstorm.seen).length === 2 && !scheduler.isBusy(session.id)), 'both planners spoke', TIMEOUT / 2);
    const after = sessionChat.history(session.id).length;
    await say('The word is: ahoy. That is everything, so write the plan.');
    await waitForPlan(after);
    console.log(sessionChat.history(session.id).map(m => `[${m.peer || m.sender}] ${m.content}`).join('\n'), '\n---\n', board.data.brainstorm?.plan?.text);
    expect(board.cards()).toEqual([]);
    await api('POST', `/sessions/${session.id}/plan/start`);
    await untilCompleted(board, TIMEOUT / 2);
    expect(fs.readFileSync(path.join(session.worktree.path, 'greeting.txt'), 'utf-8').trim().toLowerCase()).toBe('ahoy');
  });

  it('answer when tagged, and remember what was said', { timeout: TIMEOUT }, async () => {
    const repo = makeRepo({ 'notes.txt': 'The launch code word is marmalade.\n' });
    const session = await createSession(repo, team);
    created.push({ id: session.id, repo });
    const ask = async (text: string) => {
      const before = sessionChat.history(session.id).length;
      await api('POST', `/sessions/${session.id}/goal`, { goal: text });
      const settled = () => sessionChat.history(session.id).slice(before).find(m => m.replyTo);
      await until(() => !!settled(), `an answer to "${text}"`, TIMEOUT / 2 - 10_000);
      return settled()!;
    };
    const first = await ask(`@${harness}-2 what is the code word in notes.txt?`);
    expect(first).toMatchObject({ sender: 'agent', peer: `${harness}-2` });
    expect(first.content.toLowerCase()).toContain('marmalade');

    const second = await ask(`@${harness}-2 without opening any file: which word did you just tell me?`);
    expect(second.content.toLowerCase()).toContain('marmalade');
  });
});
