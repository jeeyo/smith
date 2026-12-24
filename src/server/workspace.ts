import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { config } from './config.ts';
import { localName, worktreeManager } from './worktree-manager.ts';
import type { BranchList } from '../shared/types.ts';

const exec = promisify(execFile);

export function localPath(value: string): string {
  if (value === '~') return config.homeDir;
  return path.resolve(value.startsWith('~/') ? path.join(config.homeDir, value.slice(2)) : value);
}

export function listFolders(directory = config.homeDir, showHidden = false) {
  const current = fs.realpathSync(localPath(directory));
  const folders = fs.readdirSync(current, { withFileTypes: true })
    .filter(entry => (showHidden || !entry.name.startsWith('.')) && (entry.isDirectory() || entry.isSymbolicLink()))
    .flatMap(entry => {
      const full = path.join(current, entry.name);
      try { return fs.statSync(full).isDirectory() ? [{ name: entry.name, path: full, isRepository: fs.existsSync(path.join(full, '.git')) }] : []; }
      catch { return []; }
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  return { path: current, parent: path.dirname(current) === current ? null : path.dirname(current), home: config.homeDir, folders };
}

export async function listBranches(repoPath: string): Promise<BranchList> {
  const input = localPath(repoPath);
  await worktreeManager.ensureGitRepo(input);
  const repo = fs.realpathSync(input);
  const git = (args: string[]) => exec(config.gitPath || 'git', args, { cwd: repo, timeout: 10000, maxBuffer: 4 * 1024 * 1024 });
  const [refs, head, remoteNames, open] = await Promise.all([
    git(['for-each-ref', '--format=%(refname)%00%(refname:short)%00%(symref)', 'refs/heads', 'refs/remotes']),
    git(['branch', '--show-current']),
    git(['remote']),
    worktreeManager.openBranches(repo)
  ]);
  const all = refs.stdout.split('\n').filter(Boolean).map(line => line.split('\0'));
  const branches = all.filter(([, , symref]) => !symref).map(([, short]) => short);
  const current = head.stdout.trim();

  const remotes = remoteNames.stdout.split('\n').filter(Boolean);
  const under = (prefix: string) => all.filter(([ref, , symref]) => !symref && ref.startsWith(prefix)).map(([ref]) => ref.slice(prefix.length));
  const local = under('refs/heads/');
  // The remote's own choice first, then the usual names.
  const remoteHead = all.find(([ref]) => ref === 'refs/remotes/origin/HEAD')?.[2]?.slice('refs/remotes/origin/'.length);
  const mainBranch = [remoteHead, 'main', 'master'].find(name => name && local.includes(name)) || (remoteHead ? `origin/${remoteHead}` : '');
  const mainName = mainBranch && !local.includes(mainBranch) ? localName(mainBranch, remotes) : mainBranch;
  const existing = [
    ...local.filter(name => name !== mainName).map(name => ({ name, ...(open.has(name) ? { openAt: open.get(name) } : {}) })),
    ...under('refs/remotes/').filter(name => { const short = localName(name, remotes); return short !== mainName && !local.includes(short); }).map(name => ({ name }))
  ];
  return { repoPath: repo, current, defaultBranch: branches.includes(current) ? current : branches[0] || '', mainBranch, branches, existing };
}
