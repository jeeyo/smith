import { describe, expect, it } from 'vitest';
import { Board } from '../../src/server/board.ts';
import { scheduler } from '../../src/server/scheduler.ts';
import { sessionChat } from '../../src/server/session-chat.ts';
import { LIMITS } from '../../src/shared/board.ts';
import { api, competent, finishCard, runScript, setReady, start, take, task, until, untilCompleted, useServer } from './support.ts';

/**
 * Section 2 of docs/designs/peer-board.md: "Work stops and asks the user when the team is
 * stuck, instead of looping." Every turn costs the user real usage, so a goal must always be
 * moving, finished, or telling the user why it is not.
 */

useServer();
const ONE = [{ agentId: 'claude', model: 'opus' }];
/** Turns a peer may spend on an unchanged board before Smith has to stop waking it. */
const TURN_BUDGET = 10;

const explained = (board: Board) =>
  board.data.goal.status !== 'running' || !!board.data.goal.waitingReason || board.cards().some(c => c.state === 'needs_user');

describe('Turns that achieve nothing are bounded', () => {
  it.each([
    ['reads the board and declines the work', true],
    ['never reaches the board tools', false]
  ])('when a worker %s', async (_label, readsBoard) => {
    let turns = 0;
    runScript(async (_peer, tool) => {
      turns++;
      if (readsBoard) await tool('board_read');
      await new Promise(r => setTimeout(r, 5));
    });
    const { board } = await start([task('Anything', 'a.txt')], ONE);
    await until(() => turns > TURN_BUDGET || explained(board), 'Smith to stop or explain');
    board.pause('measured');
    expect(turns).toBeLessThanOrEqual(TURN_BUDGET);
  });
});

describe('A goal that cannot move says so', () => {
  it.each([
    'normal', 'thorough'
  ])('when the CLI of the only possible reviewer fails, in %s mode', async reviewMode => {
    runScript(async (peer, tool) => {
      if (peer.harness === 'opencode') return { ok: false, text: '', error: 'unavailable' };
      const card = await take(tool);
      if (card) await finishCard(tool, card);
    });
    // Only claude may take the work card, so only opencode may review it.
    const { board, session } = await start(
      [{ ...task('Work', 'a.txt', { minTier: 3 }), review: true }],
      [{ agentId: 'claude', model: 'opus', tier: 3 }, { agentId: 'opencode', model: 'local/m', tier: 1 }],
      { reviewMode }
    );
    if (reviewMode === 'thorough') {
      // Nothing goes in unreviewed behind the user's back, and it is said why nothing moves.
      await until(() => !!board.data.goal.waitingForReview, 'the goal to wait for a reviewer', 4000);
      expect(board.data.goal.waitingReason).toMatch(/c1 is finished, but nobody can review it\. @opencode-1/);
      expect(board.cards()[0].state).toBe('in_review');
      await api('POST', `/sessions/${session.id}/board/reviews/waive`);
    }
    // Section 7.1: with one peer left the session behaves as in Fast mode, so completing is best.
    await untilCompleted(board, 4000);
    expect(board.data.goal.waitingForReview).toBeUndefined();
    expect(sessionChat.history(session.id).filter(m => m.content.includes('goes in without a review')).map(m => m.content.includes('as you chose'))).toEqual([reviewMode === 'thorough']);
  });

  it('and opens a review the strong worker leaves to a weaker one, without asking the user', async () => {
    runScript(async (peer, tool) => {
      if (peer.id === 'strong') return void (await tool('board_read'));
      const card = await take(tool);
      if (card) await finishCard(tool, card);
    });
    const { board } = await start(
      [task('Work', 'a.txt', { minTier: 3 })],
      [
        { workerId: 'author', agentId: 'claude', model: 'opus', tier: 3 },
        { workerId: 'strong', agentId: 'codex', model: 'sol', tier: 3 },
        { workerId: 'weak', agentId: 'opencode', model: 'local/m', tier: 1 }
      ],
      { reviewMode: 'thorough' }
    );
    await until(() => !!board.data.goal.waitingReason, 'the goal to wait for a reviewer', 4000);
    expect(board.data.goal.waitingReason).toMatch(/No worker of at least the author's tier has taken c2/);
    const review = board.cards().find(c => c.kind === 'review')!;
    expect(review.state).toBe('ready');

    review.readySince! -= LIMITS.reviewerWaitMs;
    scheduler.pokeAll();
    await untilCompleted(board, 4000);
    expect(review.state).toBe('done');
    expect(review.thread.find(n => n.kind === 'result')?.author).toBe('weak');
  });

  it('and carries on by itself, reviewed, once the reviewer is back', async () => {
    runScript(competent);
    setReady('opencode', false);
    const { board, session } = await start([task('Work', 'a.txt')], [...ONE, { agentId: 'opencode', model: 'local/m' }], { reviewMode: 'thorough' });
    await until(() => !!board.data.goal.waitingForReview, 'the goal to wait for a reviewer', 4000);
    setReady('opencode');
    scheduler.pokeAll();
    await untilCompleted(board, 4000);
    expect(board.cards().find(c => c.kind === 'review')).toMatchObject({ state: 'done' });
    expect(sessionChat.history(session.id).some(m => m.content.includes('goes in without a review'))).toBe(false);
  });
});

describe('One worker in trouble does not stop the others', () => {
  it('rule 11: a peer may retry its card when the only other peer is logged out', async () => {
    let attempts = 0;
    runScript(async (peer, tool, request) => {
      if (++attempts > 1) return competent(peer, tool, request);
      await take(tool);
      return { ok: false, text: '', error: 'the CLI crashed' };
    });
    setReady('claude', false);
    const { board } = await start([task('Flaky', 'a.txt')], [...ONE, { agentId: 'opencode', model: 'local/m' }]);
    await untilCompleted(board, 4000);
  });

  it('a worker with a bad model name does not disable workers on the same CLI', async () => {
    runScript(async (peer, tool, request) => {
      if (peer.model === 'no-such-model') return { ok: false, text: '', error: 'model not found: no-such-model' };
      await new Promise(r => setTimeout(r, 100));
      return competent(peer, tool, request);
    });
    const { board, session } = await start([task('One', 'a.txt'), task('Two', 'b.txt')], [...ONE, { agentId: 'claude', model: 'no-such-model' }]);
    await untilCompleted(board, 4000);
    const notices = sessionChat.history(session.id).filter(m => m.content.includes('model not found'));
    expect(notices).toHaveLength(1);
    expect(notices[0].content).toContain('@claude-2');
  });

  it('a card held by a worker whose CLI stops working goes to another, without counting as a failure', async () => {
    let turns = 0;
    runScript(async (peer, tool, request) => {
      if (peer.harness === 'opencode') return competent(peer, tool, request);
      // It takes the card in one turn and cannot start the next.
      if (++turns === 1) return void (await take(tool));
      return { ok: false, text: '', error: 'Please run /login' };
    });
    setReady('opencode', false);
    const { board } = await start([task('One', 'a.txt')], [...ONE, { agentId: 'opencode', model: 'local/m' }]);
    await until(() => board.cards()[0].thread.length > 0, 'the card to come back');
    expect(board.cards()[0]).toMatchObject({ state: 'ready', bounces: 0 });
    setReady('opencode');
    scheduler.pokeAll();
    await untilCompleted(board, 4000);
  });

  it('waits, and says for whom, when the open card needs a worker that is logged out', async () => {
    runScript(competent);
    setReady('opencode', false);
    const { board } = await start([task('Hard', 'a.txt', { minTier: 3 })], [{ agentId: 'claude', model: 'opus', tier: 1 }, { agentId: 'opencode', model: 'local/m', tier: 3 }]);
    await until(() => !!board.data.goal.waitingReason, 'a waiting reason', 4000);
    expect(board.data.goal.waitingReason).toContain('@opencode-1');
    setReady('opencode');
    scheduler.pokeAll();
    await untilCompleted(board, 4000);
  });
});

describe('Section 7.1: a CLI that keeps failing', () => {
  it('waits, instead of asking the user, when the open card needs that worker', async () => {
    let isWorking = false;
    runScript(async (peer, tool, request) => (peer.harness === 'opencode' && !isWorking ? { ok: false, text: '', error: 'no luck' } : competent(peer, tool, request)));
    const { board, session } = await start([task('Hard', 'a.txt', { minTier: 3 })], [{ agentId: 'claude', model: 'opus', tier: 1 }, { agentId: 'opencode', model: 'local/m', tier: 3 }]);
    await until(() => !!board.data.goal.waitingReason, 'a waiting reason', 4000);
    expect(board.data.goal).toMatchObject({ status: 'running', waitingReason: expect.stringContaining('no luck') });
    // Trying again in vain is not worth another message.
    const messages = sessionChat.history(session.id).length;
    scheduler.pokeAll();
    await until(() => board.data.peers['opencode-1'].failures === 2, 'the second attempt', 4000);
    await new Promise(r => setTimeout(r, 50));
    expect(sessionChat.history(session.id)).toHaveLength(messages);
    expect(board.cards()[0].state).toBe('ready');
    isWorking = true;
    scheduler.pokeAll();
    await untilCompleted(board, 4000);
  });
});

describe('Section 7: an idle peer is woken for any card it may claim', () => {
  it('even when that card was suggested to a peer that took a different one', async () => {
    let turns = 0;
    let firstClaimed = () => {};
    const claimed = new Promise<void>(resolve => (firstClaimed = resolve));
    let release = () => {};
    const released = new Promise<void>(resolve => (release = resolve));

    runScript(async (peer, tool, request) => {
      const turn = ++turns;
      const suggested = request.prompt.match(/Suggested: (c\d+)/)?.[1];
      if (turn === 1) {
        // The prompt says it "could also take" the others, so it does, and works on it a while.
        const card = await take(tool, ids => ids.find(id => id !== suggested));
        firstClaimed();
        await released;
        return void (await finishCard(tool, card));
      }
      if (turn === 2) {
        // Its suggestion is gone, so this peer ends its turn and should be woken for the other card.
        await claimed;
        return void (await tool('card_claim', { cardId: suggested }));
      }
      return competent(peer, tool, request);
    });
    const { board } = await start([task('One', 'a.txt'), task('Two', 'b.txt')], [...ONE, { agentId: 'claude', model: 'sonnet' }]);
    try {
      await until(() => board.cards().some(c => c.state === 'done'), 'the idle peer to finish the free card', 4000);
    } finally {
      release();
    }
  });
});

describe('Section 12: problems in the spec reach the user', () => {
  it('names a task that was left out because it has no acceptance criteria', async () => {
    runScript(async () => {});
    const { reply, board } = await start([task('Kept', 'a.txt'), task('Forgotten', 'b.txt', { acceptance: [] })], ONE);
    board.pause('checked');
    expect(reply).toContain('Forgotten');
  });

  it('says that the task list could not be read, not that there is none', async () => {
    runScript(async () => {});
    const { reply, board } = await start('{ "tasks": [ { "title": "A", } ] }', ONE);
    board.pause('checked');
    expect(reply).not.toContain('has no task list');
    expect(reply).toContain('not valid JSON');
    expect(board.data.goal.status).toBe('idle');
  });

  it('says when a task waits for one that does not exist', async () => {
    runScript(async () => {});
    const { reply, board } = await start([task('Kept', 'a.txt', { dependsOn: ['typo'] })], ONE);
    board.pause('checked');
    expect(reply).toContain('typo');
  });
});
