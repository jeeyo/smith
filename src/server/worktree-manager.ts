import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { config } from './config.ts';
import { BranchState, WorktreeInfo, WorktreeDiffSummary, WorktreeDiffFile, ChangedFile } from '../shared/types.ts';

const execFileAsync = promisify(execFile);

/** A push may run the repository's own hooks, but must not wait forever for a remote. */
const PUSH_TIMEOUT_MS = 120_000;

/**
 * Branch/ref names are passed to git as argv entries (never through a shell), but a name
 * starting with '-' would still be parsed as an option, so refs are validated up front.
 */
/** The local branch for a remote one: `origin/feat/x` becomes `feat/x`. */
export function localName(branch: string, remotes: string[]): string {
  const remote = remotes.filter(r => branch.startsWith(`${r}/`)).sort((a, b) => b.length - a.length)[0] ?? branch.split('/')[0];
  return branch.slice(remote.length + 1);
}

/**
 * What the names of a session's card branches and scratch checkouts start with. The branch of a new
 * session is unique. One the user has may see several sessions, and must not get their leftovers.
 */
export function workPrefix(worktree: WorktreeInfo): string {
  return worktree.startCommit ? `smith/${path.basename(worktree.path)}` : worktree.branch;
}

export function assertSafeRef(ref: string, label: string = 'ref'): string {
  if (
    typeof ref !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(ref) ||
    ref.includes('..') ||
    ref.endsWith('/') ||
    ref.endsWith('.lock')
  ) {
    throw new Error(`Invalid git ${label}: ${JSON.stringify(ref)}`);
  }
  return ref;
}

/**
 * Reads `git diff --numstat -z`: "<adds>\t<dels>\t<path>\0", or for a rename
 * "<adds>\t<dels>\t\0<old>\0<new>\0". Binary files report "-" for both counts.
 */
export function parseNumstat(output: string): Array<{ file: string; from?: string; additions: number; deletions: number }> {
  const changes = [];
  const fields = output.split('\0');
  for (let i = 0; i < fields.length; i++) {
    const [adds, dels, ...rest] = fields[i].split('\t');
    if (rest.length === 0) continue;
    const name = rest.join('\t');
    const counts = { additions: parseInt(adds, 10) || 0, deletions: parseInt(dels, 10) || 0 };
    changes.push(name ? { file: name, ...counts } : { from: fields[++i], file: fields[++i], ...counts });
  }
  return changes;
}

/** A full object id, which unlike a ref cannot be read as an option or an expression. */
export function assertObjectId(id: unknown): string {
  if (typeof id !== 'string' || !/^([0-9a-f]{40}|[0-9a-f]{64})$/.test(id)) {
    throw new Error(`Invalid git object id: ${JSON.stringify(id)}`);
  }
  return id;
}

export class WorktreeManager {
  private get gitBinary(): string {
    return config.gitPath && fs.existsSync(config.gitPath) ? config.gitPath : 'git';
  }

  private async runGit(args: string[], cwd: string, env: Record<string, string> = {}, timeout = 0): Promise<{ stdout: string; stderr: string }> {
    // Paths are read from the output, so git must not escape the ones that are not ASCII.
    return execFileAsync(this.gitBinary, ['-c', 'core.quotePath=false', ...args], {
      cwd,
      timeout,
      maxBuffer: 10 * 1024 * 1024,
      env: {
        ...process.env,
        ...env,
        GIT_AUTHOR_NAME: process.env.GIT_AUTHOR_NAME || 'Smith',
        GIT_AUTHOR_EMAIL: process.env.GIT_AUTHOR_EMAIL || 'smith@local',
        GIT_COMMITTER_NAME: process.env.GIT_COMMITTER_NAME || 'Smith',
        GIT_COMMITTER_EMAIL: process.env.GIT_COMMITTER_EMAIL || 'smith@local'
      }
    });
  }

  /**
   * True only when `dir` is the root of its own git working tree.
   *
   * A plain directory may sit inside the user's repository, so git commands run there
   * would silently act on that parent repository. Every mutating command must be gated
   * on this check.
   */
  async isWorktreeRoot(dir: string): Promise<boolean> {
    try {
      if (!fs.existsSync(dir)) return false;
      const { stdout } = await this.runGit(['rev-parse', '--show-toplevel'], dir);
      return fs.realpathSync(stdout.trim()) === fs.realpathSync(dir);
    } catch {
      return false;
    }
  }

  async ensureGitRepo(repoPath: string): Promise<boolean> {
    if (!(await this.isWorktreeRoot(repoPath))) {
      throw new Error(`Choose the root of an existing Git repository: ${repoPath}`);
    }
    return true;
  }

  async createWorktree(repoPath: string, branchName: string, baseBranch: string = 'main'): Promise<WorktreeInfo> {
    assertSafeRef(branchName, 'branch name');
    assertSafeRef(baseBranch, 'base branch');
    await this.ensureGitRepo(repoPath);
    try {
      await this.runGit(['rev-parse', '--verify', `${baseBranch}^{commit}`], repoPath);
    } catch {
      throw new Error(`Base branch "${baseBranch}" was not found. Choose an existing branch with at least one commit.`);
    }

    const worktreeDir = path.join(repoPath, '.worktrees', branchName.replace(/[^a-zA-Z0-9_-]/g, '-'));
    if (!fs.existsSync(path.dirname(worktreeDir))) {
      fs.mkdirSync(path.dirname(worktreeDir), { recursive: true });
    }

    await this.excludeWorktrees(repoPath);

    if (fs.existsSync(worktreeDir)) {
      if (!(await this.isWorktreeRoot(worktreeDir))) {
        throw new Error(`Worktree path already exists and is not a Git worktree: ${worktreeDir}`);
      }
      const { stdout } = await this.runGit(['branch', '--show-current'], worktreeDir);
      if (stdout.trim() !== branchName) throw new Error(`Worktree path is on a different branch: ${worktreeDir}`);
    } else {
      let branchExists = false;
      try {
        await this.runGit(['show-ref', '--verify', `refs/heads/${branchName}`], repoPath);
        branchExists = true;
      } catch {}
      try {
        await this.runGit(branchExists
          ? ['worktree', 'add', worktreeDir, branchName]
          : ['worktree', 'add', '-b', branchName, worktreeDir, baseBranch], repoPath);
      } catch (err: any) {
        throw new Error(`Could not create the Git worktree: ${String(err.stderr || err.message).trim()}`);
      }
    }

    return this.getWorktreeInfo(worktreeDir, branchName, baseBranch);
  }

  /** The branches that are checked out, and in which worktree. Git allows each in one only. */
  async openBranches(repoPath: string): Promise<Map<string, string>> {
    const { stdout } = await this.runGit(['worktree', 'list', '--porcelain', '-z'], repoPath);
    const open = new Map<string, string>();
    let dir = '';
    for (const line of stdout.split('\0')) {
      if (line.startsWith('worktree ')) dir = line.slice('worktree '.length);
      // Git remembers a worktree whose folder was deleted by hand; it holds nothing any more.
      else if (line.startsWith('branch refs/heads/') && fs.existsSync(dir)) open.set(line.slice('branch refs/heads/'.length), dir);
    }
    return open;
  }

  /**
   * A worktree on a branch that is there already, for a session that continues it. A branch that
   * only a remote has gets a local one that tracks it. The folder is always a new one: deleting
   * the session removes it, so it must never be a worktree the user made.
   */
  async openBranch(repoPath: string, wanted: string, baseBranch: string, id: string): Promise<WorktreeInfo> {
    assertSafeRef(wanted, 'branch name');
    assertSafeRef(baseBranch, 'base branch');
    await this.ensureGitRepo(repoPath);
    const exists = (ref: string) => this.runGit(['show-ref', '--verify', '--quiet', ref], repoPath).then(() => true, () => false);
    const remotes = (await this.runGit(['remote'], repoPath)).stdout.split('\n').filter(Boolean);
    let branch = wanted;
    let remote = false;
    if (!(await exists(`refs/heads/${wanted}`))) {
      if (!(await exists(`refs/remotes/${wanted}`))) throw new Error(`Branch "${wanted}" was not found.`);
      branch = localName(wanted, remotes);
      remote = true;
      if (await exists(`refs/heads/${branch}`)) throw new Error(`There is a local branch "${branch}" already. Choose that one instead of "${wanted}".`);
    }
    if (branch === baseBranch) throw new Error(`Choose another branch to compare "${branch}" with.`);
    await this.runGit(['rev-parse', '--verify', `${baseBranch}^{commit}`], repoPath).catch(() => {
      throw new Error(`Branch "${baseBranch}" to compare with was not found.`);
    });
    const openAt = (await this.openBranches(repoPath)).get(branch);
    if (openAt) throw new Error(`"${branch}" is checked out in ${openAt}, and Git allows that in one place only. Switch to another branch there, then try again.`);

    const dir = path.join(repoPath, '.worktrees', `${branch.replace(/[^a-zA-Z0-9_-]/g, '-')}-${id}`);
    if (fs.existsSync(dir)) throw new Error(`Worktree path already exists: ${dir}`);
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    await this.excludeWorktrees(repoPath);
    try {
      await this.runGit(['worktree', 'prune'], repoPath);
      await this.runGit(remote
        ? ['worktree', 'add', remotes.some(r => wanted.startsWith(`${r}/`)) ? '--track' : '--no-track', '-b', branch, dir, `refs/remotes/${wanted}`]
        : ['worktree', 'add', dir, branch], repoPath);
    } catch (err: any) {
      throw new Error(`Could not create the Git worktree: ${String(err.stderr || err.message).trim()}`);
    }
    const { stdout } = await this.runGit(['rev-parse', 'HEAD'], dir);
    return { ...(await this.getWorktreeInfo(dir, branch, baseBranch)), startCommit: stdout.trim() };
  }

  /**
   * Keeps .worktrees/ out of the user's `git status`, through the repository's own exclude file:
   * it is not tracked, so nothing shows up in a diff.
   */
  private async excludeWorktrees(repoPath: string): Promise<void> {
    const ignored = await this.runGit(['check-ignore', '-q', '.worktrees/x'], repoPath).then(() => true, () => false);
    if (ignored) return;
    try {
      const { stdout } = await this.runGit(['rev-parse', '--git-path', 'info/exclude'], repoPath);
      const file = path.resolve(repoPath, stdout.trim());
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf-8') : '';
      fs.appendFileSync(file, `${text && !text.endsWith('\n') ? '\n' : ''}# Smith's session worktrees\n/.worktrees/\n`);
    } catch (err) {
      console.warn(`[worktrees] could not exclude .worktrees/ in ${repoPath}:`, err);
    }
  }

  async getWorktreeInfo(worktreePath: string, branch: string, baseBranch: string): Promise<WorktreeInfo> {
    try {
      if (!(await this.isWorktreeRoot(worktreePath))) throw new Error('not a git worktree');
      const { stdout } = await this.runGit(['status', '--porcelain'], worktreePath);
      const dirtyFiles = stdout.split('\n').filter(Boolean).map(line => line.substring(3).trim());
      return {
        path: worktreePath,
        branch,
        baseBranch,
        isClean: dirtyFiles.length === 0,
        dirtyFiles
      };
    } catch {
      return {
        path: worktreePath,
        branch,
        baseBranch,
        isClean: true,
        dirtyFiles: []
      };
    }
  }

  async getDiff(worktreePath: string): Promise<string> {
    try {
      if (!(await this.isWorktreeRoot(worktreePath))) throw new Error('not a git worktree');
      const { stdout } = await this.runGit(['diff', 'HEAD'], worktreePath);
      return stdout || '(No uncommitted diff)';
    } catch {
      return '(Diff unavailable or no commits)';
    }
  }

  /**
   * Retrieves structured per-file additions/deletions and merge check
   */
  async getDiffSummary(
    worktreePath: string,
    branch: string,
    baseBranch: string = 'main'
  ): Promise<WorktreeDiffSummary> {
    const files: WorktreeDiffFile[] = [];
    let totalAdditions = 0;
    let totalDeletions = 0;
    let canMergeCleanly = true;

    try {
      // 1. Try git diff --numstat against baseBranch or HEAD
      let diffOutput = '';
      if (!(await this.isWorktreeRoot(worktreePath))) throw new Error('not a git worktree');
      try {
        const res = await this.runGit(
          ['diff', '--numstat', '-z', `${assertSafeRef(baseBranch)}...${assertSafeRef(branch)}`],
          worktreePath
        );
        diffOutput = res.stdout;
      } catch {
        const res = await this.runGit(['diff', '--numstat', '-z', 'HEAD'], worktreePath);
        diffOutput = res.stdout;
      }

      for (const { file, from, additions, deletions } of parseNumstat(diffOutput)) {
        totalAdditions += additions;
        totalDeletions += deletions;
        files.push({ file, additions, deletions, status: deletions === 0 && !from ? 'added' : 'modified' });
      }
    } catch {
      // Ignore git command error
    }

    return {
      branch,
      baseBranch,
      totalAdditions,
      totalDeletions,
      changedFilesCount: files.length,
      files,
      canMergeCleanly
    };
  }

  async commit(worktreePath: string, message: string): Promise<string> {
    if (!(await this.isWorktreeRoot(worktreePath))) {
      throw new Error(`Git commit failed: ${worktreePath} is not a git worktree`);
    }
    try {
      await this.runGit(['add', '-A'], worktreePath);
      const { stdout } = await this.runGit(['commit', '-m', message], worktreePath);
      return stdout;
    } catch (err: any) {
      throw new Error(`Git commit failed: ${err.message}`);
    }
  }

  /**
   * The local branch a session is merged into. A session may be based on a remote's branch;
   * checking that out would leave the merge commit on no branch, so its local one takes it.
   */
  async mergeTarget(repoPath: string, baseBranch: string): Promise<{ branch: string; create?: string }> {
    const exists = (ref: string) => this.runGit(['show-ref', '--verify', '--quiet', ref], repoPath).then(() => true, () => false);
    if (await exists(`refs/heads/${baseBranch}`)) return { branch: baseBranch };
    const remote = `refs/remotes/${baseBranch}`;
    if (!(await exists(remote))) throw new Error(`There is no branch "${baseBranch}" to merge into.`);
    const remotes = (await this.runGit(['remote'], repoPath)).stdout.split('\n').filter(Boolean);
    const branch = assertSafeRef(localName(baseBranch, remotes), 'base branch');
    return await exists(`refs/heads/${branch}`) ? { branch } : { branch, create: remote };
  }

  /**
   * One-click merge from session worktree branch into baseBranch. A base that is checked out,
   * also in another session's worktree, is merged into right there; otherwise the repository
   * is switched to it first.
   */
  async mergeWorktree(repoPath: string, branch: string, baseBranch: string = 'main'): Promise<{
    success: boolean;
    commit: string;
    branch: string;
    baseBranch: string;
    message: string;
  }> {
    try {
      assertSafeRef(branch, 'branch name');
      assertSafeRef(baseBranch, 'base branch');
      await this.ensureGitRepo(repoPath);

      const target = await this.mergeTarget(repoPath, baseBranch);
      if (target.create) await this.runGit(['branch', '--track', target.branch, target.create], repoPath);
      baseBranch = target.branch;
      const openAt = (await this.openBranches(repoPath)).get(baseBranch);
      const dir = openAt ?? repoPath;
      // A merge started by someone else: ours would fail, and aborting it would undo theirs.
      if (await this.runGit(['rev-parse', '-q', '--verify', 'MERGE_HEAD'], dir).then(() => true, () => false)) {
        throw new Error(`There is an unfinished merge in ${dir}. Finish or abort it, then try again.`);
      }
      if (!openAt) await this.runGit(['checkout', baseBranch], repoPath);
      else if (!(await this.isWorktreeRoot(openAt))) throw new Error(`${openAt} is not a git worktree`);
      try {
        await this.runGit(
          ['merge', branch, '--no-edit', '-m', `Merge ${branch} into ${baseBranch} via Smith`],
          dir
        );
      } catch (mergeErr: any) {
        // Never report a merge that did not happen; restore the repo to its pre-merge state.
        try {
          await this.runGit(['merge', '--abort'], dir);
        } catch {
          // No merge in progress (e.g. unknown branch)
        }
        const detail = String(mergeErr.stdout || mergeErr.stderr || mergeErr.message || '').trim();
        return {
          success: false,
          commit: '',
          branch,
          baseBranch,
          message: `Could not merge ${branch} into ${baseBranch}; the merge was aborted. ${detail}`.trim()
        };
      }

      const { stdout: sha } = await this.runGit(['rev-parse', '--short', 'HEAD'], dir);
      return {
        success: true,
        commit: sha.trim() || 'HEAD',
        branch,
        baseBranch,
        message: `Successfully merged ${branch} into ${baseBranch}.`
      };
    } catch (err: any) {
      return {
        success: false,
        commit: '',
        branch,
        baseBranch,
        message: err.message
      };
    }
  }

  /**
   * One-click discard of unmerged worktree modifications
   */
  async discardWorktree(repoPath: string, worktreePath: string, branch: string): Promise<{
    success: boolean;
    branch: string;
    message: string;
  }> {
    try {
      // reset/clean are destructive: only ever run them inside the session's own worktree.
      if (await this.isWorktreeRoot(worktreePath)) {
        await this.runGit(['reset', '--hard', 'HEAD'], worktreePath);
        await this.runGit(['clean', '-fd'], worktreePath);
      }
      return {
        success: true,
        branch,
        message: `Changes on branch ${branch} discarded.`
      };
    } catch (err: any) {
      return {
        success: false,
        branch,
        message: err.message
      };
    }
  }

  /** True if everything on the branch is in its base already, also after a squash merge, and nothing is uncommitted. */
  async nothingToMerge(repoPath: string, worktreePath: string, branch: string, baseBranch: string): Promise<boolean> {
    try {
      if (!(await this.isWorktreeRoot(worktreePath))) return false;
      if ((await this.runGit(['status', '--porcelain'], worktreePath)).stdout.trim()) return false;
      return (await this.mergedInto(repoPath, branch, baseBranch)) !== null;
    } catch {
      return false;
    }
  }

  /**
   * The base branch that merging the branch would not change. A session based on a remote's
   * branch is merged into the local one, so either may have the work.
   */
  private async mergedInto(repoPath: string, branch: string, baseBranch: string): Promise<string | null> {
    const local = await this.mergeTarget(repoPath, baseBranch).then(t => t.branch, () => baseBranch);
    for (const base of new Set([local, baseBranch])) {
      try {
        const [merged, before] = await Promise.all([
          this.runGit(['merge-tree', '--write-tree', assertSafeRef(base), assertSafeRef(branch)], repoPath),
          this.runGit(['rev-parse', `${assertSafeRef(base)}^{tree}`], repoPath)
        ]);
        if (merged.stdout.trim() === before.stdout.trim()) return base;
      } catch {
        // A conflict, or a branch that is gone: not something to call merged.
      }
    }
    return null;
  }

  /** The remote and the name there that a push of the branch goes to. */
  private async pushTarget(repoPath: string, { branch, startCommit }: WorktreeInfo): Promise<{ remote: string; name: string } | null> {
    const remotes = (await this.runGit(['remote'], repoPath)).stdout.split('\n').filter(Boolean);
    const { stdout } = await this.runGit(
      ['for-each-ref', '--format=%(push:remotename)%09%(upstream:remotename)%09%(upstream:remoteref)', `refs/heads/${assertSafeRef(branch)}`],
      repoPath
    );
    const [pushRemote, upstream, upstreamRef] = stdout.trimEnd().split('\t');
    const remote = [pushRemote, upstream, 'origin'].find(r => r && remotes.includes(r)) ?? (remotes.length === 1 ? remotes[0] : undefined);
    if (!remote) return null;
    // A new branch made from a remote's branch has that one as its upstream. The work must not
    // go straight there; only a branch the user had before has an upstream they chose.
    const name = startCommit && remote === upstream && upstreamRef ? upstreamRef.replace(/^refs\/heads\//, '') : branch;
    return { remote, name };
  }

  /** Whether the branch is merged and pushed. Asks only the local repository, never the remote. */
  async branchState(repoPath: string, worktree: WorktreeInfo): Promise<BranchState> {
    const baseBranch = worktree.baseBranch || 'main';
    const [base, mergedInto, target] = await Promise.all([
      this.mergeTarget(repoPath, baseBranch).then(t => t.branch, () => baseBranch),
      this.mergedInto(repoPath, worktree.branch, baseBranch),
      this.pushTarget(repoPath, worktree)
    ]);
    const pushed = !!target && await this.runGit(
      ['merge-base', '--is-ancestor', `refs/heads/${worktree.branch}`, `refs/remotes/${target.remote}/${target.name}`],
      repoPath
    ).then(() => true, () => false);
    return { base, mergedInto, remote: target?.remote ?? null, pushed };
  }

  /** Pushes the session's branch, never by force. A push that the remote refuses is reported. */
  async pushBranch(repoPath: string, worktree: WorktreeInfo): Promise<{ success: boolean; message: string }> {
    try {
      // The repository's pre-push hook should see the session's files, not the user's checkout.
      if (!(await this.isWorktreeRoot(worktree.path))) throw new Error(`${worktree.path} is not a git worktree`);
      const target = await this.pushTarget(repoPath, worktree);
      if (!target) throw new Error('This repository has no remote to push to.');
      await this.runGit(
        ['push', target.remote, `refs/heads/${worktree.branch}:refs/heads/${assertSafeRef(target.name)}`],
        worktree.path,
        // Nobody could answer a prompt for a password.
        { GIT_TERMINAL_PROMPT: '0' },
        PUSH_TIMEOUT_MS
      );
      return { success: true, message: `Pushed ${worktree.branch} to ${target.remote}.` };
    } catch (err: any) {
      const why = err.killed ? 'the remote did not answer in time.' : String(err.stderr || err.message).trim();
      return { success: false, message: `Could not push ${worktree.branch}: ${why}` };
    }
  }

  async removeWorktree(repoPath: string, worktreePath: string): Promise<boolean> {
    try {
      await this.runGit(['worktree', 'remove', '--force', worktreePath], repoPath);
      return true;
    } catch {
      // Manual directory removal fallback, restricted to Smith's own .worktrees folder
      const rel = path.relative(path.join(path.resolve(repoPath), '.worktrees'), path.resolve(worktreePath));
      const isSessionDir = rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
      if (isSessionDir && fs.existsSync(worktreePath)) {
        fs.rmSync(worktreePath, { recursive: true, force: true });
      }
      return true;
    }
  }

  // ---- Per-card worktrees (docs/designs/peer-board.md, section 9) --------------------------

  private cardWorktreeDir(repoPath: string, cardBranch: string): string {
    return path.join(repoPath, '.worktrees', cardBranch.replace(/[^a-zA-Z0-9_-]/g, '-'));
  }

  /**
   * Creates (or reuses) the branch and worktree a card is worked on in.
   * Without a real worktree the card's diff could not be checked against its scope.
   */
  async createCardWorktree(repoPath: string, cardBranch: string, fromRef: string): Promise<string> {
    assertSafeRef(cardBranch, 'card branch');
    assertSafeRef(fromRef, 'base ref');
    const dir = this.cardWorktreeDir(repoPath, cardBranch);
    if (await this.isWorktreeRoot(dir)) return dir;
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    try {
      await this.runGit(['worktree', 'add', '-b', cardBranch, dir, fromRef], repoPath);
    } catch {
      // The branch exists already (the card was claimed before and its worktree was removed).
      await this.runGit(['worktree', 'prune'], repoPath);
      await this.runGit(['worktree', 'add', dir, cardBranch], repoPath);
    }
    return dir;
  }

  /**
   * Brings the cards merged since into a card's worktree, so a card that waited for another
   * sees its files. Unfinished work is committed first. Returns the files left in conflict.
   */
  async updateCardWorktree(cardWorktree: string, sessionBranch: string, message: string): Promise<string[]> {
    assertSafeRef(sessionBranch, 'session branch');
    const inConflict = async () => {
      const { stdout } = await this.runGit(['diff', '--name-only', '--diff-filter=U', '-z'], cardWorktree);
      return stdout.split('\0').filter(Boolean);
    };
    // An earlier holder left in the middle of resolving; committing now would bury the markers.
    const unresolved = await inConflict();
    if (unresolved.length > 0) return unresolved;
    await this.commitAll(cardWorktree, message);
    try {
      await this.runGit(['merge', '--no-edit', '--no-verify', sessionBranch], cardWorktree);
      return [];
    } catch (err) {
      const files = await inConflict();
      if (files.length === 0) throw err;
      return files;
    }
  }

  /** Files in which a branch adds conflict markers that nobody resolved. */
  async conflictMarkers(worktreePath: string, baseRef: string): Promise<string[]> {
    assertSafeRef(baseRef, 'base ref');
    const { stdout } = await this.runGit(['diff', '-U0', '--no-color', '--no-ext-diff', `${baseRef}...HEAD`], worktreePath);
    return stdout
      .split(/^diff --git /m)
      .filter(part => /^\+<{7} /m.test(part) && /^\+>{7} /m.test(part))
      .map(part => part.match(/^\+\+\+ b\/(.+?)\t?$/m)?.[1] || 'a file');
  }

  /** Commits everything in a worktree. Returns the HEAD commit, whether or not anything changed. */
  async commitAll(worktreePath: string, message: string): Promise<string> {
    if (!(await this.isWorktreeRoot(worktreePath))) {
      throw new Error(`${worktreePath} is not a git worktree`);
    }
    await this.runGit(['add', '-A'], worktreePath);
    const { stdout: staged } = await this.runGit(['status', '--porcelain'], worktreePath);
    if (staged.trim()) {
      await this.runGit(['commit', '--no-verify', '-m', message], worktreePath);
    }
    const { stdout } = await this.runGit(['rev-parse', '--short', 'HEAD'], worktreePath);
    return stdout.trim();
  }

  /** The full id of the commit checked out there. */
  async head(worktreePath: string): Promise<string> {
    return (await this.runGit(['rev-parse', 'HEAD'], worktreePath)).stdout.trim();
  }

  /** Files and line count a branch changes relative to where it left `baseRef`. */
  async diffStat(worktreePath: string, baseRef: string): Promise<{ files: string[]; lines: number }> {
    assertSafeRef(baseRef, 'base ref');
    const { stdout } = await this.runGit(['diff', '--numstat', '-z', `${baseRef}...HEAD`], worktreePath);
    const files: string[] = [];
    let lines = 0;
    for (const change of parseNumstat(stdout)) {
      lines += change.additions + change.deletions;
      // A rename touches both names, and both must be in the card's scope.
      files.push(...(change.from ? [change.from, change.file] : [change.file]));
    }
    return { files, lines };
  }

  async diffText(worktreePath: string, baseRef: string, maxChars: number = 60000): Promise<string> {
    assertSafeRef(baseRef, 'base ref');
    try {
      const { stdout } = await this.runGit(['diff', `${baseRef}...HEAD`], worktreePath);
      return stdout.length > maxChars
        ? stdout.slice(0, maxChars) + `\n… [diff truncated at ${maxChars} characters; read the files in the worktree for the rest]`
        : stdout;
    } catch (err: any) {
      return `(diff unavailable: ${err.message})`;
    }
  }

  /**
   * Merges a card branch into the session branch, inside the session worktree. A conflicting
   * merge is aborted and its files are reported so a peer can resolve them on a card.
   */
  async mergeCardBranch(
    sessionWorktree: string,
    cardBranch: string,
    message: string
  ): Promise<{ ok: true; commit: string } | { ok: false; files: string[]; error: string }> {
    assertSafeRef(cardBranch, 'card branch');
    if (!(await this.isWorktreeRoot(sessionWorktree))) {
      return { ok: false, files: [], error: `${sessionWorktree} is not a git worktree` };
    }
    // Anything left uncommitted in the session worktree would make the merge refuse to start.
    await this.commitAll(sessionWorktree, 'chore: save uncommitted session changes');
    try {
      await this.runGit(['merge', '--no-ff', '--no-verify', cardBranch, '-m', message], sessionWorktree);
    } catch (err: any) {
      let files: string[] = [];
      try {
        const { stdout } = await this.runGit(['diff', '--name-only', '--diff-filter=U'], sessionWorktree);
        files = stdout.split('\n').filter(Boolean);
      } catch {}
      try {
        await this.runGit(['merge', '--abort'], sessionWorktree);
      } catch {}
      return { ok: false, files, error: String(err.stdout || err.stderr || err.message || '').trim() };
    }
    const { stdout } = await this.runGit(['rev-parse', '--short', 'HEAD'], sessionWorktree);
    return { ok: true, commit: stdout.trim() };
  }

  /** Brings the session branch into a card worktree, leaving any conflict markers for a peer to resolve. */
  async startConflictResolution(cardWorktree: string, sessionBranch: string): Promise<void> {
    assertSafeRef(sessionBranch, 'session branch');
    if (!(await this.isWorktreeRoot(cardWorktree))) return;
    try {
      await this.runGit(['merge', '--no-verify', sessionBranch, '-m', `Merge ${sessionBranch} to resolve conflicts`], cardWorktree);
    } catch {
      // Expected: the conflict is now in the working tree.
    }
  }

  /**
   * A value that changes whenever the files in a worktree change: its commit, its uncommitted
   * diff, and the size and modification time of each untracked file.
   */
  async fingerprint(worktreePath: string): Promise<string | undefined> {
    if (!(await this.isWorktreeRoot(worktreePath))) return undefined;
    const [{ stdout: head }, { stdout: diff }, { stdout: untracked }] = await Promise.all([
      this.runGit(['rev-parse', 'HEAD'], worktreePath),
      this.runGit(['diff', 'HEAD', '--binary'], worktreePath),
      this.runGit(['ls-files', '--others', '--exclude-standard', '-z'], worktreePath)
    ]);
    const hash = crypto.createHash('sha256').update(head).update('\0').update(diff);
    for (const file of untracked.split('\0').filter(Boolean)) {
      try {
        const stat = fs.statSync(path.join(worktreePath, file));
        hash.update(`\0${file}\0${stat.size}\0${stat.mtimeMs}`);
      } catch {
        hash.update(`\0${file}`);
      }
    }
    return hash.digest('hex');
  }

  // ---- Reading changes ---------------------------------------------------------------------

  /**
   * Saves the files of a worktree, uncommitted and untracked ones included, as a git tree and
   * returns its id. It works on a copy of the index, so the worktree does not notice.
   */
  async snapshot(worktreePath: string): Promise<string> {
    if (!(await this.isWorktreeRoot(worktreePath))) throw new Error(`${worktreePath} is not a git worktree`);
    const { stdout } = await this.runGit(['rev-parse', '--git-path', 'index'], worktreePath);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'smith-index-'));
    try {
      const index = path.join(tmp, 'index');
      // Starting from the real index spares git from reading every unchanged file again.
      const real = path.resolve(worktreePath, stdout.trim());
      if (fs.existsSync(real)) fs.copyFileSync(real, index);
      const env = { GIT_INDEX_FILE: index };
      await this.runGit(['add', '-A'], worktreePath, env);
      return (await this.runGit(['write-tree'], worktreePath, env)).stdout.trim();
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  /** The commit at which a worktree's branch left `baseRef`. */
  async forkPoint(worktreePath: string, baseRef: string): Promise<string> {
    const { stdout } = await this.runGit(['merge-base', assertSafeRef(baseRef, 'base ref'), 'HEAD'], worktreePath);
    return stdout.trim();
  }

  /** The files that differ between two trees or commits. */
  async changedFiles(worktreePath: string, from: string, to: string): Promise<ChangedFile[]> {
    const range = ['-M', '-z', assertObjectId(from), assertObjectId(to), '--'];
    const [{ stdout: counts }, { stdout: names }] = await Promise.all([
      this.runGit(['diff', '--no-ext-diff', '--numstat', ...range], worktreePath),
      this.runGit(['diff', '--no-ext-diff', '--name-status', ...range], worktreePath)
    ]);
    // "<status>\0<path>\0", or for a rename "R<score>\0<old>\0<new>\0".
    const status = new Map<string, ChangedFile['status']>();
    const fields = names.split('\0').filter(Boolean);
    for (let i = 0; i < fields.length; i += 2) {
      const letter = fields[i][0];
      if (letter === 'R') i++;
      status.set(fields[i + 1], letter === 'A' ? 'added' : letter === 'D' ? 'deleted' : letter === 'R' ? 'renamed' : 'modified');
    }
    return parseNumstat(counts).map(({ file, from: oldFile, additions, deletions }) => ({
      file,
      ...(oldFile ? { oldFile } : {}),
      status: status.get(file) || 'modified',
      additions,
      deletions
    }));
  }

  /** The diff of one file between two trees; `oldFile` is its former name if it was renamed. */
  async filePatch(worktreePath: string, from: string, to: string, file: string, oldFile?: string): Promise<string> {
    const { stdout } = await this.runGit(
      ['--literal-pathspecs', 'diff', '--no-color', '--no-ext-diff', '-M', assertObjectId(from), assertObjectId(to), '--', ...(oldFile ? [oldFile] : []), file],
      worktreePath
    );
    return stdout;
  }

  /** The Markdown files in a tree. */
  async markdownFiles(worktreePath: string, tree: string): Promise<string[]> {
    const { stdout } = await this.runGit(['ls-tree', '-r', '-z', '--name-only', '--full-tree', assertObjectId(tree)], worktreePath);
    return stdout.split('\0').filter(f => /\.(md|mdx|markdown)$/i.test(f));
  }

  /** Every file in the worktree that git does not ignore. */
  async files(worktreePath: string): Promise<string[]> {
    const list = async (...args: string[]) => (await this.runGit(['ls-files', '-z', ...args], worktreePath)).stdout.split('\0').filter(Boolean);
    const [present, deleted] = await Promise.all([list('--cached', '--others', '--exclude-standard'), list('--deleted')]);
    const gone = new Set(deleted);
    return Array.from(new Set(present)).filter(f => !gone.has(f)).sort();
  }

  /** A file's text in a tree, or undefined if it is not there. A tree holds nothing outside the repository. */
  async fileAt(worktreePath: string, tree: string, file: string): Promise<string | undefined> {
    const { stdout: entry } = await this.runGit(['--literal-pathspecs', 'ls-tree', '--full-tree', '-z', assertObjectId(tree), '--', file], worktreePath);
    const blob = entry.match(/^\d+ blob ([0-9a-f]+)\t/)?.[1];
    return blob ? (await this.runGit(['cat-file', 'blob', blob], worktreePath)).stdout : undefined;
  }

  private lobbyDir(repoPath: string, prefix: string, peerId: string): string {
    return this.cardWorktreeDir(repoPath, `${prefix}--lobby-${peerId}`);
  }

  /**
   * A scratch checkout of the session branch for a peer's turns before it claims a card. It is
   * reset at the start of every such turn, so nothing written there reaches the session branch.
   */
  async prepareLobby(repoPath: string, sessionBranch: string, peerId: string, prefix = sessionBranch): Promise<string> {
    assertSafeRef(sessionBranch, 'session branch');
    const dir = this.lobbyDir(repoPath, prefix, peerId);
    if (await this.isWorktreeRoot(dir)) {
      await this.runGit(['checkout', '--force', '--detach', sessionBranch], dir);
      await this.runGit(['clean', '-fd'], dir);
      return dir;
    }
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    await this.runGit(['worktree', 'prune'], repoPath);
    await this.runGit(['worktree', 'add', '--force', '--detach', dir, sessionBranch], repoPath);
    return dir;
  }

  /** Removes the scratch checkouts of every peer a session ever had. */
  async removeLobbies(repoPath: string, prefix: string): Promise<void> {
    const start = path.basename(this.lobbyDir(repoPath, prefix, ''));
    const root = path.join(repoPath, '.worktrees');
    if (!fs.existsSync(root)) return;
    for (const name of fs.readdirSync(root)) {
      if (name.startsWith(start)) await this.removeWorktree(repoPath, path.join(root, name));
    }
  }

  async removeCardWorktree(repoPath: string, worktreePath: string, cardBranch?: string): Promise<void> {
    await this.removeWorktree(repoPath, worktreePath);
    if (cardBranch) {
      try {
        await this.runGit(['branch', '-D', assertSafeRef(cardBranch, 'card branch')], repoPath);
      } catch {
        // Branch already gone
      }
    }
  }
}

export const worktreeManager = new WorktreeManager();
