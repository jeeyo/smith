import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ChildProcess } from 'node:child_process';
import type { CliOff, CliTool, CliTools } from '../shared/types.ts';
import type { HarnessId } from '../shared/board.ts';
import { getAgentAdapter, HARNESSES, isHarness } from './adapters/index.ts';
import { killTree, runCli, spawnCli } from './process-utils.ts';

/**
 * What the user has configured in their own agent CLIs: MCP servers and skills.
 *
 * Each CLI is asked for its own list, since only it knows how plugins, project files and
 * precedence work out. No prompt is sent, so this spends no usage. A CLI may start the servers
 * while it answers; it is stopped as soon as it has. Only names and descriptions leave this
 * file: the CLIs also report commands, addresses and credentials.
 */

const TIMEOUT_MS = 15_000;
const FRESH_MS = 60_000;

type Listing = Pick<CliTools, 'mcpServers' | 'skills'>;

const byName = (a: CliTool, b: CliTool) => a.name.localeCompare(b.name);
const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : undefined);

/** Starts a CLI, hands it to `ask`, and stops it when the answer is in, or takes too long. */
async function withCli<T>(bin: string, args: string[], options: { cwd: string; env?: Record<string, string>; stdin?: boolean }, ask: (proc: ChildProcess) => Promise<T>): Promise<T> {
  const proc = spawnCli(bin, args, {
    cwd: options.cwd,
    env: { ...process.env, ...options.env },
    stdio: [options.stdin ? 'pipe' : 'ignore', 'pipe', 'pipe']
  });
  let stderr = '';
  let timer: NodeJS.Timeout | undefined;
  proc.stderr?.on('data', d => { stderr = (stderr + d).slice(-2000); });
  proc.stdin?.on('error', () => {});
  const ended = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('it did not answer in time')), TIMEOUT_MS);
    proc.on('error', reject);
    proc.on('close', code => reject(new Error(stderr.trim().split('\n').pop()?.slice(0, 200) || `it exited with code ${code}`)));
  });
  try {
    return await Promise.race([ask(proc), ended]);
  } finally {
    clearTimeout(timer);
    killTree(proc);
  }
}

/** Calls `onMessage` for every line of JSON the CLI prints. */
function jsonLines(proc: ChildProcess, onMessage: (message: any) => void) {
  let rest = '';
  proc.stdout?.setEncoding('utf8');
  proc.stdout?.on('data', d => {
    const lines = (rest + d).split('\n');
    rest = lines.pop()!;
    for (const line of lines) {
      let message: any;
      try { message = JSON.parse(line); } catch { continue; }
      onMessage(message);
    }
  });
}

/**
 * Claude Code answers control requests on stdin before any prompt is sent. Its commands include the
 * skills. `get_context_usage` lists those too, but it counts tokens first and can take a minute.
 */
function listClaude(bin: string, cwd: string): Promise<Listing> {
  const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--settings', '{"disableAllHooks":true}'];
  return withCli(bin, args, { cwd, stdin: true }, proc => new Promise((resolve, reject) => {
    const answers: Record<string, any> = {};
    jsonLines(proc, message => {
      if (message?.type !== 'control_response') return;
      const { request_id: id, response, error } = message.response || {};
      if (error) return reject(new Error(String(error).slice(0, 200)));
      answers[id] = response || {};
      if (!answers.commands || !answers.servers) return;
      resolve({
        mcpServers: (answers.servers.mcpServers || []).map((s: any) => {
          const plugin = /^plugin:([^:]+):(.+)$/.exec(s.name);
          return { id: s.name, name: plugin ? plugin[2] : s.name, source: plugin ? `${plugin[1]} plugin` : s.scope === 'project' ? 'this repository' : undefined };
        }),
        skills: (answers.commands.commands || [])
          .filter((c: any) => !c.builtin)
          .map((c: any) => {
            // Only what a plugin brings has no source; its name starts with the plugin's.
            const plugin = c.source ? undefined : /^([^:]+):/.exec(c.name)?.[1];
            return { id: c.name, name: c.name, description: text(c.description), source: plugin ? `${plugin} plugin` : c.source === 'project' ? 'this repository' : undefined };
          })
      });
    });
    const ask = (id: string, subtype: string) => proc.stdin!.write(`${JSON.stringify({ type: 'control_request', request_id: id, request: { subtype } })}\n`);
    ask('commands', 'initialize');
    ask('servers', 'mcp_status');
  }));
}

/** OpenCode lists both through its own server; a private one is started on a free port. */
function listOpencode(bin: string, cwd: string): Promise<Listing> {
  const password = Math.random().toString(36).slice(2);
  return withCli(bin, ['serve', '--port', '0'], { cwd, env: { OPENCODE_SERVER_PASSWORD: password } }, async proc => {
    const base = await new Promise<string>(resolve => {
      let out = '';
      proc.stdout?.on('data', d => {
        out += d;
        const url = out.match(/http:\/\/[^\s]+/);
        if (url) resolve(url[0].replace(/\/$/, ''));
      });
    });
    const get = async (route: string): Promise<any[]> => {
      const res = await fetch(`${base}${route}?${new URLSearchParams({ 'location[directory]': cwd })}`, {
        headers: { Authorization: `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}` },
        signal: AbortSignal.timeout(TIMEOUT_MS)
      });
      const data = res.ok ? (await res.json())?.data : undefined;
      if (!Array.isArray(data)) throw new Error('it did not list its tools; a newer OpenCode may be needed');
      return data;
    };
    // Skills are found while the server runs: its own at once, the user's a moment later. The
    // list is complete when it has stopped growing.
    let skills: any[] = [];
    let settled = Date.now();
    const started = Date.now();
    while (Date.now() - settled < 1000 || Date.now() - started < 2000) {
      const now = await get('/api/skill');
      if (now.length !== skills.length) settled = Date.now();
      skills = now;
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    return {
      mcpServers: (await get('/api/mcp')).map(s => ({ id: s.name, name: s.name })),
      // Its built-in skills have no file of their own.
      skills: skills.filter(s => !String(s.path || '').startsWith('skill://')).map(s => ({
        id: s.id, name: s.id, description: text(s.description), source: String(s.path || '').startsWith(cwd + path.sep) ? 'this repository' : undefined
      }))
    };
  });
}

/** One question to Codex's app server, which answers without a prompt. */
export function askCodex(bin: string, cwd: string, method: string, params: object): Promise<any> {
  return withCli(bin, ['app-server'], { cwd, stdin: true }, proc => new Promise((resolve, reject) => {
    const send = (message: object) => proc.stdin!.write(`${JSON.stringify(message)}\n`);
    jsonLines(proc, message => {
      if (message.error) return reject(new Error(String(message.error.message).slice(0, 200)));
      if (message.id === 1) {
        send({ method: 'initialized' });
        send({ id: 2, method, params });
      } else if (message.id === 2) {
        resolve(message.result);
      }
    });
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'smith', title: 'Smith', version: '1' } } });
  }));
}

/** Codex: servers from `codex mcp list --json`, skills from its app server. */
async function listCodex(bin: string, cwd: string): Promise<Listing> {
  const [servers, skills] = await Promise.all([
    runCli(bin, ['mcp', 'list', '--json'], { cwd, timeoutMs: TIMEOUT_MS }).then(res => {
      if (res.code !== 0) throw new Error((res.stderr.trim() || 'it could not list its MCP servers').slice(0, 200));
      return JSON.parse(res.stdout) as any[];
    }),
    askCodex(bin, cwd, 'skills/list', { cwds: [cwd] }).then(result => (result?.data || []).flatMap((entry: any) => entry.skills || []) as any[])
  ]);
  return {
    mcpServers: servers.map(s => ({ id: s.name, name: s.name })),
    skills: skills.filter(s => s.scope !== 'system').map(s => ({
      id: s.name, name: s.name, description: text(s.shortDescription) || text(s.description), source: s.scope === 'repo' ? 'this repository' : undefined
    }))
  };
}

/** The Cursor CLI has no list to ask for, so its two config locations are read. */
async function listCursor(_bin: string, cwd: string): Promise<Listing> {
  const mcpServers = new Map<string, CliTool>();
  const skills = new Map<string, CliTool>();
  for (const [root, source] of [[os.homedir(), undefined], [cwd, 'this repository']] as const) {
    const dir = path.join(root, '.cursor');
    try {
      for (const name of Object.keys(JSON.parse(fs.readFileSync(path.join(dir, 'mcp.json'), 'utf-8')).mcpServers || {})) mcpServers.set(name, { id: name, name, source });
    } catch {}
    try {
      for (const name of fs.readdirSync(path.join(dir, 'skills'))) {
        if (fs.existsSync(path.join(dir, 'skills', name, 'SKILL.md'))) skills.set(name, { id: name, name, source });
      }
    } catch {}
  }
  return { mcpServers: [...mcpServers.values()], skills: [...skills.values()] };
}

const listers: Record<HarnessId, (bin: string, cwd: string) => Promise<Listing>> = {
  claude: listClaude, opencode: listOpencode, codex: listCodex, cursor: listCursor
};

const cache = new Map<string, { at: number; listing: Promise<CliTools> }>();

async function list(harness: HarnessId, cwd: string): Promise<CliTools> {
  const adapter = getAgentAdapter(harness);
  // Nothing in the Cursor CLI limits one run to some of its servers and skills.
  const base: CliTools = { agentId: harness, name: adapter.name, selectable: harness !== 'cursor', mcpServers: [], skills: [] };
  try {
    if (!adapter.isInstalled()) throw new Error('it is not installed');
    const found = await listers[harness](adapter.getBinaryPath(), cwd);
    return { ...base, mcpServers: found.mcpServers.sort(byName), skills: found.skills.sort(byName) };
  } catch (err: any) {
    return { ...base, selectable: false, error: err?.message || String(err) };
  }
}

/** The tools of each CLI as it would see them in `cwd`. Answers are reused for a minute. */
export function listCliTools(harnesses: HarnessId[], cwd: string, refresh = false): Promise<CliTools[]> {
  return Promise.all(harnesses.map(harness => {
    const key = `${harness}\0${cwd}`;
    const known = cache.get(key);
    if (known && !refresh && Date.now() - known.at < FRESH_MS) return known.listing;
    const listing = list(harness, cwd);
    cache.set(key, { at: Date.now(), listing });
    void listing.then(result => { if (result.error && cache.get(key)?.listing === listing) cache.delete(key); });
    return listing;
  }));
}

/** Reads names of servers and skills per CLI, as a client sends them in `field`; throws on anything that is not lists of names. */
export function parseCliOff(input: unknown, field = 'off'): CliOff | undefined {
  if (input === undefined || input === null) return undefined;
  if (typeof input !== 'object' || Array.isArray(input)) throw new Error(`${field} must map a CLI to lists of mcpServers and skills.`);
  const off: CliOff = {};
  for (const [harness, value] of Object.entries(input as Record<string, any>)) {
    if (!isHarness(harness)) throw new Error(`Unknown CLI: ${harness}. Use ${HARNESSES.join(', ')}.`);
    const names = (key: 'mcpServers' | 'skills'): string[] => {
      const list = value?.[key] ?? [];
      if (!Array.isArray(list) || !list.every(n => typeof n === 'string' && n.length > 0 && n.length <= 200)) throw new Error(`${field}.${harness}.${key} must be a list of names.`);
      return Array.from(new Set<string>(list));
    };
    off[harness] = { mcpServers: names('mcpServers'), skills: names('skills') };
  }
  return off;
}
