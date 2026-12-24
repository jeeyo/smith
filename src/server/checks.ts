import { stripVTControlCharacters } from 'node:util';
import { BoardError, matchesScope } from './board.ts';
import { runCli } from './process-utils.ts';
import { workPrefix, worktreeManager } from './worktree-manager.ts';
import { CheckResult, GOAL_DEFAULTS, GOAL_MOST, GoalTerms, LIMITS, Pursuit } from '../shared/board.ts';
import type { Session } from '../shared/types.ts';

/**
 * Runs the checks of a goal in Goal mode. The server runs them and not a worker, so that the goal
 * ends when they pass and not when a model says so (docs/designs/peer-board.md, section 10.1).
 */

/** Set for the server itself. A check must not pick them up: NODE_ENV alone changes what npm installs. */
const OWN_ENV = { PORT: undefined, HOST: undefined, DIST_PATH: undefined, NODE_ENV: undefined, SMITH_STORAGE_DIR: undefined, SMITH_DESKTOP: undefined };

/** Splits a command into its arguments. It is run without a shell, so what only a shell understands is refused. */
export function splitCommand(command: string): string[] {
  const refuse = (what: string) => new BoardError('invalid', `The check \`${command}\` ${what}. Checks run without a shell: give each command a line of its own, and put anything more in a script of the repository.`);
  const args: string[] = [];
  let current: string | undefined;
  let quote = '';
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote) {
      if (c === quote) quote = '';
      else if (quote === '"' && (c === '$' || c === '`')) throw refuse(`uses ${c}`);
      else if (quote === '"' && c === '\\' && '"\\'.includes(command[i + 1])) current += command[++i];
      else current += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      current ??= '';
    } else if (/\s/.test(c)) {
      if (current !== undefined) args.push(current);
      current = undefined;
    } else if ('|&;<>()$`'.includes(c)) {
      throw refuse(`uses ${c}`);
    } else if ('*?'.includes(c)) {
      throw refuse(`has ${c} outside quotes`);
    } else if (c === '\\' && process.platform !== 'win32' && i + 1 < command.length) {
      current = (current ?? '') + command[++i];
    } else {
      current = (current ?? '') + c;
    }
  }
  if (quote) throw refuse('has a quote that is not closed');
  if (current !== undefined) args.push(current);
  if (args.length === 0) throw new BoardError('invalid', 'A check is empty.');
  if (/^\w+=/.test(args[0])) throw refuse(`sets ${args[0].split('=')[0]}`);
  return args;
}

/** Checks what the user, or another program, sent as the terms of a goal. */
export function readTerms(raw: any): Required<GoalTerms> {
  const invalid = (message: string) => new BoardError('invalid', message);
  const list = (value: unknown, name: string): string[] => {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.some(v => typeof v !== 'string')) throw invalid(`${name} must be a list of texts.`);
    return Array.from(new Set(value.map(v => v.trim()).filter(Boolean)));
  };
  const amount = (value: unknown, name: 'rounds' | 'minutes'): number => {
    if (value === undefined) return GOAL_DEFAULTS[name];
    if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > GOAL_MOST[name]) throw invalid(`${name} must be a whole number from 1 to ${GOAL_MOST[name]}.`);
    return value as number;
  };
  const checks = list(raw?.checks, 'checks');
  if (checks.length === 0) throw invalid('Goal mode needs at least one check: a command that succeeds once the goal is met.');
  if (checks.length > GOAL_MOST.checks) throw invalid(`A goal can have ${GOAL_MOST.checks} checks at most.`);
  checks.forEach(splitCommand);
  const protect = list(raw.protect, 'protect');
  const outside = protect.find(p => p.startsWith('/') || p.startsWith('!') || p.split(/[\\/]/).includes('..'));
  if (outside) throw invalid(`"${outside}" cannot be protected. Give paths inside the repository, such as tests/**.`);
  return { checks, protect, rounds: amount(raw.rounds, 'rounds'), minutes: amount(raw.minutes, 'minutes') };
}

export interface ChecksOutcome {
  commit: string;
  results: CheckResult[];
  protectedChanges: string[];
}

/**
 * Runs the checks one after another on what is committed on the session branch, in a checkout of
 * their own. Workers have no part in it, and what Git ignores stays there, so an install is quick
 * the next time. Throws if a command cannot be started, which says nothing about the work.
 */
export async function runChecks(session: Session, pursuit: Pursuit, signal: AbortSignal): Promise<ChecksOutcome> {
  if (!(await worktreeManager.isWorktreeRoot(session.worktree.path))) throw new Error('this session has no Git worktree.');
  const dir = await worktreeManager.prepareLobby(session.repoPath, session.worktree.branch, '_checks', workPrefix(session.worktree));
  const commit = await worktreeManager.head(dir);

  let protectedChanges: string[] = [];
  if (pursuit.protect.length > 0 && pursuit.protectedAt && pursuit.protectedAt !== commit) {
    const changed = await worktreeManager.changedFiles(dir, pursuit.protectedAt, commit);
    protectedChanges = changed.flatMap(c => [c.file, ...(c.oldFile ? [c.oldFile] : [])]).filter(f => matchesScope(f, pursuit.protect));
    if (protectedChanges.length > 0) return { commit, results: [], protectedChanges };
  }

  const results: CheckResult[] = [];
  for (const command of pursuit.checks) {
    const [bin, ...args] = splitCommand(command);
    const started = Date.now();
    // One log in the order it was printed, as in a terminal.
    let output = '';
    const run = await runCli(bin, args, {
      cwd: dir,
      timeoutMs: LIMITS.checkMs,
      signal,
      env: OWN_ENV,
      onLine: line => {
        output = `${output}${line}\n`.slice(-LIMITS.checkOutputChars * 2);
        return false;
      }
    });
    if (run.aborted) throw new Error('they were stopped.');
    if (run.spawnError) throw new Error(`\`${bin}\` could not be started (${run.spawnError}).`);
    results.push({
      command,
      passed: !run.timedOut && run.code === 0,
      exitCode: run.timedOut ? undefined : run.code,
      seconds: Math.round((Date.now() - started) / 1000),
      output: stripVTControlCharacters(output).trim().slice(-LIMITS.checkOutputChars)
    });
  }
  return { commit, results, protectedChanges };
}
