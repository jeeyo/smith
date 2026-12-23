import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Board } from '../../src/server/board.ts';
import { competent, createSession, finishCard, git, makeRepo, runScript, start, take, task, until, untilCompleted, useServer, write } from './support.ts';

/** Worktrees, scope checks and merging (docs/designs/peer-board.md, sections 5 and 9). */

useServer();
const ONE = [{ agentId: 'claude', model: 'opus' }];
const TWO = [...ONE, { agentId: 'claude', model: 'sonnet' }];

describe('README: your checkout is never touched', () => {
  it('leaves git status clean in a repository that does not ignore .worktrees/', async () => {
    const repo = makeRepo();
    await createSession(repo, ONE);
    expect(git(repo, 'status', '--porcelain')).toBe('');
  });
});

describe('Rule 5: work inside the scope can be submitted', () => {
  async function submitWith(fileScope: string[], change: (dir: string) => void) {
    let first: any;
    runScript(async (_peer, tool) => {
      const card = await take(tool);
      if (!card) return;
      if (card.kind !== 'work') return void (await finishCard(tool, card));
      if (first) return;
      change(card.worktreePath);
      first = await tool('card_submit', { cardId: card.id, summary: 'did it' });
    });
    const { session } = await start([task('Change', '', { fileScope })], ONE, { files: { 'src/old.ts': 'export const value = 1;\n'.repeat(5) } });
    await until(() => !!first, 'the submit was answered');
    return { first, session };
  }

  it('when a file was renamed', async () => {
    const { first, session } = await submitWith(['src/old.ts', 'src/new.ts'], dir => fs.renameSync(path.join(dir, 'src/old.ts'), path.join(dir, 'src/new.ts')));
    expect(first).toMatchObject({ isError: false, outcome: 'done' });
    expect(fs.existsSync(path.join(session.worktree.path, 'src/new.ts'))).toBe(true);
  });

  it('but not when a file was renamed from outside the scope', async () => {
    const { first } = await submitWith(['src/new.ts'], dir => fs.renameSync(path.join(dir, 'src/old.ts'), path.join(dir, 'src/new.ts')));
    expect(first).toMatchObject({ isError: true, error: 'out_of_scope' });
    expect(JSON.stringify(first)).toContain('src/old.ts');
  });

  it('when a file name is not ASCII', async () => {
    const { first } = await submitWith(['src/café.md'], dir => write(dir, 'src/café.md', 'menu\n'));
    expect(first).toMatchObject({ isError: false, outcome: 'done' });
  });
});

describe('Section 8: replanning around a missing piece', () => {
  it('gives a card that waited for another card the files that card produced', async () => {
    let blocked = false;
    let sawHelper: boolean | undefined;
    runScript(async (_peer, tool) => {
      const card = await take(tool);
      if (!card) return;
      if (card.title === 'Guards' && !blocked) {
        blocked = true;
        const helper = await tool('card_create', { ...task('Token types', 'src/types.ts'), description: 'types', reason: 'guards need them', planVersion: card.planVersion });
        await tool('card_block', { cardId: card.id, reason: 'needs token types', waitFor: [helper.cardId] });
        return;
      }
      if (card.title === 'Guards') sawHelper = fs.existsSync(path.join(card.worktreePath, 'src/types.ts'));
      await finishCard(tool, card);
    });
    const { board } = await start([task('Guards', 'src/guards.ts')], ONE);
    await untilCompleted(board);
    expect(sawHelper).toBe(true);
  });
});

describe('Section 9: a card picked up again', () => {
  it('asks for conflicts with cards finished since to be resolved, and keeps the earlier work', async () => {
    let blocked = false;
    let told: any;
    let refused: any;
    runScript(async (_peer, tool) => {
      const state = await tool('board_read');
      const id = state.yourCards[0] || state.claimable[0];
      if (!id) return;
      const { card, ...claim } = await tool('card_claim', { cardId: id });
      if (card.title === 'Guards' && !blocked) {
        blocked = true;
        write(card.worktreePath, 'src/shared.ts', 'guards\n');
        const helper = await tool('card_create', { ...task('Types', 'src/shared.ts'), description: 'types', reason: 'needed', planVersion: state.planVersion });
        await tool('card_block', { cardId: card.id, reason: 'needs types', waitFor: [helper.cardId] });
        return;
      }
      if (card.title === 'Guards') {
        told = claim;
        refused = await tool('card_submit', { cardId: card.id, summary: 'done' });
        write(card.worktreePath, 'src/shared.ts', 'types and guards\n');
        await tool('card_submit', { cardId: card.id, summary: 'done' });
        return;
      }
      await finishCard(tool, card);
    });
    const { board, session } = await start([task('Guards', 'src/shared.ts')], ONE);
    await untilCompleted(board);
    expect(told.conflicts).toEqual(['src/shared.ts']);
    expect(refused).toMatchObject({ isError: true });
    expect(fs.readFileSync(path.join(session.worktree.path, 'src/shared.ts'), 'utf-8')).toBe('types and guards\n');
  });
});

describe('Section 9: merge conflicts', () => {
  it('does not merge a resolution that still has conflict markers', async () => {
    // Turns start before start() returns the board.
    let board: Board | undefined;
    let resolutions = 0;
    runScript(async (peer, tool) => {
      // Reaching for different cards keeps either peer from losing a claim race.
      const card = await take(tool, ids => (peer.id === 'claude-2' ? ids.at(-1) : ids[0]));
      if (!card) return;
      if (card.kind === 'merge-conflict') {
        // The first resolution is handed in untouched, the next one is real.
        if (++resolutions > 1) write(card.worktreePath, 'shared.txt', 'left and right\n');
        await tool('card_submit', { cardId: card.id, summary: 'resolved' });
        return;
      }
      if (card.title === 'Right') {
        await until(() => board?.cards()[0].state === 'done', 'left merged');
        const { planVersion } = await tool('board_read');
        await tool('card_edit', { cardId: card.id, changes: { fileScope: ['other.txt', 'shared.txt'] }, reason: 'needs it', planVersion });
        write(card.worktreePath, 'shared.txt', 'right\n');
        await tool('card_submit', { cardId: card.id, summary: 'right' });
        return;
      }
      if (card.title === 'Left') await until(() => board?.cards()[1].state === 'claimed', 'right branched');
      await finishCard(tool, card);
    });
    const started = await start([task('Left', 'shared.txt'), task('Right', 'other.txt')], TWO, { files: { 'shared.txt': 'base\n' } });
    board = started.board;
    await untilCompleted(board);
    expect(resolutions).toBeGreaterThan(0);
    expect(git(started.session.worktree.path, 'log', '-p', '--first-parent', '-m')).not.toContain('+<<<<<<<');
  });
});

describe('Section 12: planning a bare goal', () => {
  it('does not complete a goal for which no work card was ever created', async () => {
    runScript(async (peer, tool, request) => {
      const card = await take(tool);
      if (card?.kind === 'plan') await tool('card_submit', { cardId: card.id, summary: 'Planned.' });
      else if (card) await finishCard(tool, card);
      else await competent(peer, tool, request);
    });
    const { board } = await start('', ONE);
    expect(board.cards().map(c => c.kind)).toEqual(['plan']);
    await until(() => board.cards()[0].state !== 'ready' && board.cards()[0].state !== 'claimed', 'the plan card was handed in').catch(() => {});
    await until(() => board.data.goal.status !== 'running', 'the goal settled', 3000).catch(() => {});
    expect(board.data.goal.status).not.toBe('completed');
  });

  it('tells the planner what is missing, and completes once there is work', async () => {
    let refused: any;
    runScript(async (peer, tool, request) => {
      const card = await take(tool);
      if (card?.kind !== 'plan') return void (card && (await finishCard(tool, card)));
      refused ??= await tool('card_submit', { cardId: card.id, summary: 'Planned.' });
      await tool('card_create', { ...task('Work', 'a.txt'), description: 'work', reason: 'the goal', planVersion: card.planVersion });
      await tool('card_submit', { cardId: card.id, summary: 'Planned.' });
    });
    const { board } = await start('', ONE);
    await untilCompleted(board);
    expect(refused).toMatchObject({ isError: true });
    expect(JSON.stringify(refused)).toContain('card_create');
  });

  it('pauses instead of completing when every card was cancelled', async () => {
    runScript(async (_peer, tool) => {
      const card = await take(tool);
      if (card) await tool('card_cancel', { cardId: card.id, reason: 'not needed', planVersion: card.planVersion });
    });
    const { board } = await start([task('Work', 'a.txt')], ONE);
    await until(() => board.data.goal.status !== 'running', 'the goal settled');
    expect(board.data.goal).toMatchObject({ status: 'paused' });
    expect(board.data.goal.pauseReason).toContain('Nothing was done');
  });
});
