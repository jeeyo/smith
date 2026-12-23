import { beforeEach, describe, expect, it } from 'vitest';
import { Board, emptyBoard } from '../src/server/board.ts';
import { agreed, isPass, nextSpeaker, planners } from '../src/server/brainstorm.ts';
import { Tier } from '../src/shared/board.ts';

/** Who has the word in plan mode. */

let board: Board;
const team = (...peers: Array<[string, Tier]>) => board.setPeers(peers.map(([id, tier]) => ({ id, harness: 'claude', model: id, tier })));
/** Gives the next planner its turn, and returns who that was. */
function turn(writes?: string): string | undefined {
  const peer = nextSpeaker(board);
  if (!peer) return undefined;
  const { round, plan } = board.data.brainstorm!;
  if (writes) board.writePlan(peer.id, writes, [], 'It was wrong');
  board.spoke(peer.id, round, plan?.revision || 0);
  return peer.id;
}

beforeEach(() => {
  board = new Board(emptyBoard('s1'));
  team(['a', 3], ['b', 3], ['c', 2]);
});

describe('Planners', () => {
  it('are all workers of the highest tier that can run', () => {
    expect(planners(board).map(p => p.id)).toEqual(['a', 'b']);
    board.canRun = p => p.tier < 3;
    expect(planners(board).map(p => p.id)).toEqual(['c']);
    board.canRun = () => false;
    expect(planners(board)).toEqual([]);
  });

  it('each speak once per message, and a different one opens each time', () => {
    board.discuss();
    expect([turn(), turn(), turn()]).toEqual(['a', 'b', undefined]);
    board.discuss();
    expect([turn(), turn(), turn()]).toEqual(['b', 'a', undefined]);
  });

  it('look again when the plan changed after they spoke, until all have seen it', () => {
    board.discuss();
    expect(turn('# One')).toBe('a');
    expect(turn('# Two')).toBe('b');
    expect(agreed(board)).toEqual(['b']);
    expect(turn()).toBe('a');
    expect(agreed(board).sort()).toEqual(['a', 'b']);
    expect(turn()).toBeUndefined();
  });

  it('that keep rewriting each other stop and leave it to the user', () => {
    board.discuss();
    let turns = 0;
    while (turn(`# Version ${turns}`)) expect(++turns).toBeLessThan(20);
    expect(turns).toBe(4);
  });

  it('may change a draft another one finished only with an objection', () => {
    board.discuss('# From the user');
    const { round } = board.data.brainstorm!;
    board.writePlan('a', '# One', ['Which colour?']);
    board.writePlan('b', '# Two', []);
    board.writePlan('b', '# Two, own correction', []);
    expect(() => board.writePlan('a', '# Two, reworded', [])).toThrow('PASS');
    expect(board.writePlan('a', '# Two, own correction', [], 'none really').revision).toBe(4);
    expect(board.writePlan('a', '# Three', [], 'It forgets the tests').revision).toBe(5);
    // What the user says next is a reason of its own.
    board.discuss();
    expect(board.data.brainstorm!.round).toBe(round + 1);
    expect(board.writePlan('b', '# Four', []).revision).toBe(6);
  });

  it('get the word again when the user writes during their turn', () => {
    board.discuss();
    const round = board.data.brainstorm!.round;
    board.discuss();
    board.spoke('a', round, 0);
    expect([turn(), turn(), turn()].slice(0, 2).sort()).toEqual(['a', 'b']);
  });

  it('whose turn failed are not asked again until the user writes, and do not count as agreeing', () => {
    board.discuss();
    board.spoke('a', 1, 0, true);
    expect(turn('# Plan')).toBe('b');
    expect(turn()).toBeUndefined();
    expect(agreed(board)).toEqual(['b']);
    board.discuss();
    expect([turn(), turn()].sort()).toEqual(['a', 'b']);
  });
});

it('a pass is that word alone', () => {
  for (const text of ['PASS', 'pass.', '**PASS**', 'Checking the draft first.\nPASS']) expect(isPass(text)).toBe(true);
  for (const text of ['Tests pass', 'PASS, but rename it', 'All of the tests\npass', '']) expect(isPass(text)).toBe(false);
});
