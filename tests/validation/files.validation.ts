import { describe, expect, it } from 'vitest';
import { Scheduler, scheduler } from '../../src/server/scheduler.ts';
import { api, competent, finishCard, runScript, start, take, task, until, untilCompleted, useServer, write } from './support.ts';

/** The files panel: what the branch and each turn changed, and Markdown files in full. */

useServer();

const ONE = [{ workerId: 'a', agentId: 'claude', model: 'm', tier: 2 }];
const TWO = [...ONE, { workerId: 'b', agentId: 'claude', model: 'm', tier: 2 }];

const changes = (id: string, turn?: string) => api('GET', `/sessions/${id}/worktree/changes${turn ? `?turn=${turn}` : ''}`);
const names = (sets: any[]) => sets.flatMap(s => s.files.map((f: any) => `${f.status} ${f.file}`));
/** What a Smith started afresh knows of a session's turns. */
const afterRestart = (id: string) => new Scheduler().recentTurns(id);
const changed = (id: string) => scheduler.recentTurns(id).filter(t => t.changes?.length);

describe('Changes', () => {
  it('of a turn are its own, and stay readable after the card is merged', async () => {
    runScript(competent);
    const { session, board } = await start([task('First', 'a.md', { id: '1' }), task('Second', 'b.txt', { dependsOn: ['1'] })], ONE);
    await untilCompleted(board);
    await until(() => !scheduler.isBusy(session.id), 'last turn recorded');

    const turns = changed(session.id);
    expect(turns).toHaveLength(2);
    expect(names((await changes(session.id, turns[0].id)).sets)).toEqual(['added a.md']);
    const { sets } = await changes(session.id, turns[1].id);
    expect(names(sets)).toEqual(['added b.txt']);
    expect(names((await changes(session.id)).sets)).toEqual(['added a.md', 'added b.txt']);

    const { patch } = await api('GET', `/sessions/${session.id}/worktree/changes/patch?from=${sets[0].from}&to=${sets[0].to}&path=b.txt`);
    expect(patch).toContain('+// Second');
    expect((await api('GET', `/sessions/${session.id}/worktree/markdown`)).files).toEqual(['README.md', 'a.md', 'docs/spec.md']);
    expect((await api('GET', `/sessions/${session.id}/worktree/markdown?path=a.md`)).content).toBe('// First\n');
  });

  it('of an unfinished card are split between the turns that made them', async () => {
    let turn = 0;
    runScript(async (_peer, tool) => {
      const card = await take(tool);
      if (!card) return;
      if (card.kind !== 'work') return void (await finishCard(tool, card));
      turn += 1;
      write(card.worktreePath, turn === 1 ? 'half.txt' : 'a.txt', `turn ${turn}\n`);
      if (turn === 2) await tool('card_submit', { cardId: card.id, summary: 'done' });
    });
    const { session, board } = await start([task('Work', 'a.txt', { fileScope: ['a.txt', 'half.txt'] } as any)], ONE);
    await untilCompleted(board);
    const [first, second] = changed(session.id);
    expect(names((await changes(session.id, first.id)).sets)).toEqual(['added half.txt']);
    expect(names((await changes(session.id, second.id)).sets)).toEqual(['added a.txt']);
  });

  it('of a turn that gave its card back leave out what the next worker does', async () => {
    let released = false;
    let taken = false;
    runScript(async (peer, tool) => {
      if (peer.id === 'b' && !released) return;
      const card = await take(tool);
      if (!card) return;
      if (peer.id === 'a' && card.kind === 'work' && !released) {
        write(card.worktreePath, 'a.txt', 'from a\n');
        await tool('card_release', { cardId: card.id, reason: 'b knows this better' });
        released = true;
        // Still running while the other worker continues on the same files.
        await until(() => taken, 'b wrote its file');
        return;
      }
      if (card.kind === 'work') {
        write(card.worktreePath, 'b.txt', 'from b\n');
        taken = true;
        await new Promise(r => setTimeout(r, 300));
      }
      return void (card.kind === 'work' ? await tool('card_submit', { cardId: card.id, summary: 'done' }) : await finishCard(tool, card));
    });
    const { session, board } = await start([task('Work', 'a.txt', { fileScope: ['a.txt', 'b.txt'] } as any)], TWO);
    await untilCompleted(board);
    await until(() => !scheduler.isBusy(session.id), 'turns recorded');
    const byPeer = Object.fromEntries(changed(session.id).map(t => [t.peer, t]));
    expect(names((await changes(session.id, byPeer.a.id)).sets)).toEqual(['added a.txt']);
    expect(names((await changes(session.id, byPeer.b.id)).sets)).toEqual(['added b.txt']);
  });
});

describe('Turns after a restart', () => {
  it('are still there with their changes, numbered on, and go with the session', async () => {
    runScript(competent);
    const { board, session } = await start([task('One', 'a.txt')], [{ agentId: 'claude', model: 'opus' }]);
    await untilCompleted(board);
    await until(() => !scheduler.isBusy(session.id), 'the last turn to end');
    const turns = afterRestart(session.id);
    expect(turns).toEqual(scheduler.recentTurns(session.id));
    expect(turns.some(t => t.changes?.length)).toBe(true);
    expect(turns.every(t => t.endedAt && !t.activity)).toBe(true);
    expect(new Set(turns.map(t => t.id)).size).toBe(turns.length);
    await api('DELETE', `/sessions/${session.id}`);
    expect(afterRestart(session.id)).toEqual([]);
  });
});
