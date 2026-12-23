import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

vi.mock('dompurify', () => ({ default: { sanitize: (html: string) => html } }));
vi.mock('mermaid', () => ({ default: { initialize: () => {}, render: async () => ({ svg: '' }) } }));

import { readableTasks, resolveLink, turnsWithChanges } from '../src/client/components/FilesPanel.tsx';
import { worktreeManager } from '../src/server/worktree-manager.ts';
import { parsePatch } from '../src/shared/patch.ts';

describe('parsePatch', () => {
  it('numbers the lines on both sides', () => {
    const { hunks } = parsePatch('diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -3,3 +3,3 @@ function f() {\n a\n-b\n+c\n d\n');
    expect(hunks).toEqual([
      {
        context: 'function f() {',
        lines: [
          { kind: 'same', old: 3, new: 3, text: 'a' },
          { kind: 'del', old: 4, text: 'b' },
          { kind: 'add', new: 4, text: 'c' },
          { kind: 'same', old: 5, new: 5, text: 'd' }
        ]
      }
    ]);
  });

  it('does not take changed lines for headers', () => {
    const { hunks } = parsePatch('--- a/x\n+++ b/x\n@@ -1 +1 @@\n--- old rule\n+++ new rule\n\\ No newline at end of file\n');
    expect(hunks[0].lines).toEqual([
      { kind: 'del', old: 1, text: '-- old rule' },
      { kind: 'add', new: 1, text: '++ new rule', noNewline: true }
    ]);
  });

  it('recognises binary files and empty diffs', () => {
    expect(parsePatch('diff --git a/x b/x\nBinary files a/x and b/x differ\n')).toEqual({ binary: true, hunks: [] });
    expect(parsePatch('')).toEqual({ binary: false, hunks: [] });
  });
});

describe('links in a Markdown file', () => {
  it.each([
    ['docs/a.md', 'b.md', { file: 'docs/b.md' }],
    ['docs/a.md', '../README.md#setup', { file: 'README.md' }],
    ['docs/a.md', '/x/caf%C3%A9.md', { file: 'x/café.md' }],
    ['docs/100% #1.md', 'b.md', { file: 'docs/b.md' }],
    ['docs/a.md', '#some-part', { anchor: 'some-part' }],
    ['docs/a.md', 'https://example.com/x.md', { url: 'https://example.com/x.md' }],
    ['docs/a.md', 'javascript:alert(1)', null]
  ])('%s → %s', (from, href, target) => expect(resolveLink(from, href)).toEqual(target));
});

it('shows a task list as cards, and leaves one it cannot read alone', () => {
  const list = JSON.stringify({ verify: ['npm test'], tasks: [{ id: 'a', title: 'Types', acceptance: ['compiles'], fileScope: ['src/a.ts'] }, { title: 'Guards', description: 'Reject\nbad tokens', dependsOn: ['a'] }] });
  const text = readableTasks(`# Plan\n\n\`\`\`smith-tasks\n${list}\n\`\`\`\n`);
  expect(text).toContain('1. **Types**\n    - Done when: compiles\n    - Files: `src/a.ts`\n2. **Guards**: Reject bad tokens\n    - After: Types');
  expect(text).toContain('Verified with `npm test`.');
  const broken = '```smith-tasks\n{ nope\n```';
  expect(readableTasks(broken)).toBe(broken);
});

it('lists turns that changed files, newest first', () => {
  const turn = (id: string, changed: boolean) => ({ id, changes: changed ? [{ cardId: 'c1', from: 'a', to: 'b' }] : undefined }) as any;
  expect(turnsWithChanges([turn('t1', true), turn('t2', true), turn('t3', false)]).map(t => t.id)).toEqual(['t2', 't1']);
});

describe('reading changes from git', () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'smith-files-'));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@local', '-c', 'commit.gpgsign=false', ...args], { cwd: repo }).toString();
  const write = (file: string, text: string | Buffer) => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text);
  };
  let before = '';
  let after = '';

  beforeAll(async () => {
    git('init', '-b', 'main');
    write('keep.txt', 'one\ntwo\n');
    write('gone.txt', 'bye\n');
    write('old name.md', '# Title\n\nThe same text, long enough to be recognised.\n');
    write('.gitignore', 'secret.md\n');
    git('add', '.');
    git('commit', '-m', 'base');
    before = await worktreeManager.snapshot(repo);
    write('keep.txt', 'one\n2\n');
    fs.rmSync(path.join(repo, 'gone.txt'));
    fs.renameSync(path.join(repo, 'old name.md'), path.join(repo, 'café.md'));
    write('src/[id]/page.ts', 'export {};\n');
    write('src/i/page.ts', 'other\n');
    write('pic.bin', Buffer.from([0, 1, 2, 0]));
    write('secret.md', 'ignored\n');
    git('add', 'keep.txt');
    after = await worktreeManager.snapshot(repo);
  });
  afterAll(() => fs.rmSync(repo, { recursive: true, force: true }));

  it('saves uncommitted and untracked files without touching the index', () => {
    expect(git('status', '--porcelain')).toContain('M  keep.txt');
    expect(git('status', '--porcelain')).toContain('?? src/');
    expect(git('ls-tree', '-r', '--name-only', after)).not.toContain('secret.md');
  });

  it('says what happened to each file', async () => {
    const files = await worktreeManager.changedFiles(repo, before, after);
    expect(Object.fromEntries(files.map(f => [f.file, [f.status, f.oldFile, f.additions, f.deletions]]))).toEqual({
      'café.md': ['renamed', 'old name.md', 0, 0],
      'gone.txt': ['deleted', undefined, 0, 1],
      'keep.txt': ['modified', undefined, 1, 1],
      'pic.bin': ['added', undefined, 0, 0],
      'src/[id]/page.ts': ['added', undefined, 1, 0],
      'src/i/page.ts': ['added', undefined, 1, 0]
    });
  });

  it('gives the diff of exactly one file, whatever its name', async () => {
    const patch = await worktreeManager.filePatch(repo, before, after, 'src/[id]/page.ts');
    expect(patch.match(/^diff --git/gm)).toHaveLength(1);
    expect(patch).toContain('+export {};');
    expect(await worktreeManager.filePatch(repo, before, after, 'café.md', 'old name.md')).toContain('rename from old name.md');
  });

  it('reads Markdown files from the tree and nothing outside it', async () => {
    expect(await worktreeManager.markdownFiles(repo, after)).toEqual(['café.md']);
    expect(await worktreeManager.fileAt(repo, after, 'café.md')).toContain('# Title');
    expect(await worktreeManager.fileAt(repo, before, 'café.md')).toBeUndefined();
    expect(await worktreeManager.fileAt(repo, after, 'secret.md')).toBeUndefined();
    expect(await worktreeManager.fileAt(repo, after, '../x').catch(() => undefined)).toBeUndefined();
    await expect(worktreeManager.fileAt(repo, '--output=x', 'café.md')).rejects.toThrow('Invalid git object id');
  });
});
