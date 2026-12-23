import { describe, expect, it } from 'vitest';
import { Board, emptyBoard, matchesScope, scopesOverlap } from '../../src/server/board.ts';

/** Referee rules (docs/designs/peer-board.md, section 5) that need no server. */

function makeBoard(...titles: string[]) {
  const board = new Board(emptyBoard('s1'));
  board.setPeers(['a', 'b'].map(id => ({ id, harness: 'claude' as const, model: 'm', tier: 2 as const })));
  board.startGoal('Build it', '/spec.md', { verify: [], tasks: titles.map(t => ({ title: t, description: '', acceptance: ['ok'], fileScope: [t] })) });
  return board;
}

describe('Rule 4: scopes of two claimed cards must not overlap', () => {
  // Each file is covered by both scopes, so claiming both cards at once must be refused.
  it.each([
    ['src/a.ts', 'src', 'src/a.ts'],
    ['src/a.ts', 'src/**', 'src/*.ts'],
    ['src/a.test.ts', 'src', '**/*.test.ts'],
    ['src/server/x.ts', 'src/server', 'src/**/*.ts'],
    ['src/server/x.ts', 'src/server/**', 'src/**/*.ts']
  ])('%s is shared by %s and %s', (file, one, two) => {
    expect(matchesScope(file, [one])).toBe(true);
    expect(matchesScope(file, [two])).toBe(true);
    expect(scopesOverlap([one], [two])).not.toBeNull();
  });
});

describe('Scopes', () => {
  it.each([
    ['src/*.ts', 'src/*.css'],
    ['**/*.test.ts', 'src/a.ts'],
    ['src/{a,b}.ts', 'src/c.ts'],
    ['**/a.ts', 'src/ba.ts'],
    ['app/[id]/page.tsx', 'app/i/page.tsx']
  ])('%s and %s can be worked at the same time', (one, two) => expect(scopesOverlap([one], [two])).toBeNull());

  it('never lets two scopes share a file without calling it an overlap', () => {
    // Every pair of patterns against every file made from a few names, wildcards included.
    const folders = ['', 'a/', 'ab/', 'a/a/', 'a/ab/', 'ab/a/'];
    const files = folders.flatMap(dir => ['a', 'b.ts', 'ab.ts'].map(name => dir + name));
    const parts = ['a', '*', '**', '*.ts', '?b.ts', '{a,b.ts}', 'a**'];
    const patterns = ['.', ...parts.flatMap(x => [x, ...parts.flatMap(y => [`${x}/${y}`, ...parts.map(z => `${x}/${y}/${z}`)])])];
    const covered = patterns.map(p => new Set(files.filter(f => matchesScope(f, [p]))));
    const missed: string[] = [];
    patterns.forEach((p, i) => {
      for (let j = i; j < patterns.length; j++) {
        if (scopesOverlap([p], [patterns[j]])) continue;
        const shared = [...covered[i]].find(f => covered[j].has(f));
        if (shared) missed.push(`${shared}: ${p} | ${patterns[j]}`);
      }
    });
    expect(missed).toEqual([]);
    expect(covered.filter(c => c.size > 0).length).toBeGreaterThan(200);
  });

  it('are checked quickly, however odd the pattern', () => {
    const at = Date.now();
    const odd = ['{a,b}'.repeat(30), 'a**'.repeat(20), '*a'.repeat(200), '**/'.repeat(100) + 'x'];
    for (const a of odd) for (const b of odd) scopesOverlap([a], [b]);
    expect(Date.now() - at).toBeLessThan(2000);
  });
});

describe('Rule 5: a change inside the scope is accepted', () => {
  // Spellings models commonly use for "these files".
  it.each([
    ['src/a.ts', './src/a.ts'],
    ['src/deep/a.ts', 'src/**/*.ts'],
    ['src/a.ts', 'src/**/*.ts'],
    ['src/a.ts', '.'],
    ['src/a.tsx', 'src/*.{ts,tsx}']
  ])('%s is inside %s', (file, scope) => {
    expect(matchesScope(file, [scope])).toBe(true);
  });
});

describe('Section 5: a rejected change leaves the board as it was', () => {
  it('a split with an invalid part creates none of its parts', () => {
    const board = makeBoard('A');
    const [card] = board.cards();
    const parts = [
      { title: 'One', description: '', acceptance: ['ok'] },
      { title: 'Two', description: '', acceptance: [] }
    ];
    expect(() => board.split('a', card.id, parts, 'too big', board.data.planVersion)).toThrow(/acceptance/);
    expect(board.cards().map(c => c.title)).toEqual(['A']);
  });

  it('an edit with an invalid field applies none of its fields', () => {
    const board = makeBoard('A');
    const [card] = board.cards();
    const patch = { acceptance: ['changed'], dependsOn: ['c99'] };
    expect(() => board.edit('a', card.id, patch, 'why', board.data.planVersion)).toThrow(/c99/);
    expect(card.acceptance).toEqual(['ok']);
  });

  it('and does not use up the plan-edit budget', () => {
    const board = makeBoard('A');
    const [card] = board.cards();
    const version = board.data.planVersion;
    const nextCard = board.data.counters.nextCard;
    expect(() => board.create('a', { title: 'B', description: '', acceptance: [] }, 'why', version)).toThrow(/acceptance/);
    expect(() => board.create('a', { title: 'B', description: '', acceptance: ['ok'], dependsOn: ['c99'] }, 'why', version)).toThrow(/c99/);
    expect(() => board.edit('a', card.id, { dependsOn: ['c99'] }, 'why', version)).toThrow(/c99/);
    expect(board.data.counters).toMatchObject({ planEdits: 0, nextCard });
  });
});
