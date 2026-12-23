import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type * as NodePty from 'node-pty';
import type { TerminalInfo } from '../shared/types.ts';

/** What a client that attaches later is shown of the output so far. */
const REPLAY_CHARS = 200_000;

interface PTYSession extends TerminalInfo {
  replay: string;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
}

/** Set for the server itself; a dev server started in a terminal must not pick them up. */
const OWN_ENV = ['PORT', 'HOST', 'DIST_PATH', 'NODE_ENV', 'SMITH_STORAGE_DIR', 'SMITH_DESKTOP'];

function shellEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined && !OWN_ENV.includes(key)) env[key] = value;
  // An app started from Finder has no locale, and shells then garble anything but ASCII.
  if (!env.LANG && !env.LC_ALL) env.LANG = 'en_US.UTF-8';
  return { ...env, TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'Smith' };
}

/** node-pty has native code. Where that is missing, terminals fall back to plain pipes. */
const nodePty: Promise<typeof NodePty | null> = import('node-pty').then(
  module => {
    try {
      makeHelperExecutable();
    } catch {
      // Not ours to change; it may well be executable already.
    }
    return module;
  },
  err => {
    console.error(`[terminal] No TTY support: ${err.message}`);
    return null;
  }
);

/** npm unpacks node-pty's spawn-helper without its execute bit, and no shell starts without it. */
function makeHelperExecutable() {
  const from = typeof __filename === 'string' ? __filename : import.meta.url;
  const root = path.dirname(createRequire(from).resolve('node-pty/package.json'));
  const helper = path.join(root, 'prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper');
  if (fs.existsSync(helper) && !(fs.statSync(helper).mode & 0o100)) fs.chmodSync(helper, 0o755);
}

/**
 * The shells of the in-app terminal. They belong to the server, so they outlive a page reload.
 *
 * Events: 'pty:data' ({ ptyId, data }), 'pty:exit' ({ ptyId, code }).
 */
export class PTYManager extends EventEmitter {
  private ptys: Map<string, PTYSession> = new Map();

  /** `run` is a command to start with; the shell stays open after it. */
  async createPTY(id: string, cwd: string, options: { shell?: string; run?: string; cols?: number; rows?: number } = {}): Promise<TerminalInfo> {
    const pty = await nodePty;
    const windows = process.platform === 'win32';
    const shell = options.shell || (windows ? 'powershell.exe' : process.env.SHELL || '/bin/zsh');
    // As in Terminal.app: a login shell, which sets up PATH also when Smith was started from Finder.
    const args = process.platform === 'darwin' && /\/(zsh|bash|fish)$/.test(shell) ? ['-l'] : [];
    let run = options.run;
    if (run && pty && !windows) {
      // Not typed: a question in the user's shell startup (oh-my-zsh asks about updates) would
      // swallow the first letters.
      const shown = `'${`$ ${run}`.replace(/'/g, `'\\''`)}'`;
      args.push('-i', '-c', `printf '%s\\n' ${shown}\n${run}\nexec '${shell}' ${args.join(' ')}`);
      run = undefined;
    }
    const info: TerminalInfo = { ptyId: id, cwd, command: shell, tty: !!pty };

    const onData = (data: string) => {
      const session = this.ptys.get(id);
      if (session) session.replay = (session.replay + data).slice(-REPLAY_CHARS);
      this.emit('pty:data', { ptyId: id, data });
      if (run && session) {
        session.write(`${run}${pty ? '\r' : '\n'}`);
        run = undefined;
      }
    };
    const onExit = (code: number | null) => {
      if (this.ptys.delete(id)) this.emit('pty:exit', { ptyId: id, code });
    };
    const failed = (err: Error) => {
      onData(`\r\n[failed to start ${shell}: ${err.message}]\r\n`);
      onExit(null);
    };

    if (pty) {
      try {
        const proc = pty.spawn(shell, args, { name: 'xterm-256color', cols: options.cols || 80, rows: options.rows || 24, cwd, env: shellEnv() });
        this.ptys.set(id, {
          ...info,
          replay: '',
          write: data => proc.write(data),
          resize: (cols, rows) => proc.resize(cols, rows),
          kill: () => proc.kill()
        });
        proc.onData(onData);
        proc.onExit(({ exitCode }) => onExit(exitCode));
      } catch (err: any) {
        this.ptys.set(id, { ...info, replay: '', write: () => {}, resize: () => {}, kill: () => {} });
        failed(err);
      }
      return info;
    }

    const proc = spawn(shell, [], { cwd, env: shellEnv() });
    this.ptys.set(id, {
      ...info,
      replay: '',
      // A pipe, not a TTY: a carriage return would end up in the last argument.
      write: data => { if (proc.stdin.writable) proc.stdin.write(data.replace(/\r\n?/g, '\n')); },
      resize: () => {},
      kill: () => { proc.kill(); }
    });
    for (const stream of [proc.stdout, proc.stderr]) stream.setEncoding('utf8').on('data', onData);
    // Without these listeners a failed spawn or a write to a dead shell takes the server down.
    proc.on('error', failed);
    proc.stdin.on('error', () => {});
    proc.on('close', onExit);
    if (run) onData('');
    return info;
  }

  list(): TerminalInfo[] {
    return Array.from(this.ptys.values(), ({ ptyId, cwd, command, tty }) => ({ ptyId, cwd, command, tty }));
  }

  /** The output so far, or undefined when there is no such terminal. */
  replay(ptyId: string): string | undefined {
    return this.ptys.get(ptyId)?.replay;
  }

  writePTY(ptyId: string, input: string) {
    this.ptys.get(ptyId)?.write(input);
  }

  resizePTY(ptyId: string, cols: number, rows: number) {
    if (![cols, rows].every(n => Number.isInteger(n) && n > 0 && n <= 1000)) return;
    try {
      this.ptys.get(ptyId)?.resize(cols, rows);
    } catch {
      // The shell has just ended.
    }
  }

  terminatePTY(ptyId: string) {
    try {
      this.ptys.get(ptyId)?.kill();
    } catch {
      // Already gone.
    }
  }

  terminateAll() {
    for (const id of this.ptys.keys()) this.terminatePTY(id);
  }
}

export const ptyManager = new PTYManager();
