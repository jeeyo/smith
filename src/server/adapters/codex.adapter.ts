import { brief, describeTool, onEvents } from './activity.ts';
import type { ResolvedServer } from '../catalog.ts';
import { AgentAdapter, TurnRequest, TurnResult } from './types.ts';
import { AgentHealthStatus } from '../../shared/types.ts';
import { HarnessId } from '../../shared/board.ts';
import { runCli } from '../process-utils.ts';
import { binaryInstalled, configuredBinary, lastWords, switchedOff, versionProbe } from './shared.ts';

export class CodexAdapter implements AgentAdapter {
  readonly agentId: HarnessId = 'codex';
  readonly name = 'OpenAI Codex';

  getBinaryPath(): string {
    return configuredBinary('codex');
  }

  isInstalled(): boolean {
    return binaryInstalled(this.getBinaryPath());
  }

  probeHealth(): Promise<AgentHealthStatus> {
    return versionProbe('codex', this.name, this.getBinaryPath(), 'Install the Codex CLI, or set its path in App Settings.');
  }

  /** The servers Codex has for this directory, asked only if some are to be left out. */
  private async serverKinds(request: TurnRequest): Promise<Map<string, string>> {
    if (switchedOff(request).mcpServers.length === 0) return new Map();
    const res = await runCli(this.getBinaryPath(), ['mcp', 'list', '--json'], { cwd: request.cwd, timeoutMs: 20_000, signal: request.signal });
    try {
      return new Map((JSON.parse(res.stdout) as any[]).map(s => [String(s.name), String(s.transport?.type)]));
    } catch {
      return new Map();
    }
  }

  /**
   * `codex exec` with the board attached through per-run config overrides. The bearer token is
   * passed in an environment variable so it never appears in the process arguments.
   *
   * Managed approval keeps the worker inside Codex's workspace sandbox and honors local
   * requirements instead of asking to disable protections for the whole machine.
   */
  async runTurn(request: TurnRequest): Promise<TurnResult> {
    const env: Record<string, string> = { SMITH_BOARD_TOKEN: request.mcp.token };
    const args = [
      'exec',
      '--json',
      '--skip-git-repo-check',
      '--approve-for-me',
      '-m', request.model,
      '-c', `mcp_servers.board.url=${JSON.stringify(request.mcp.url)}`,
      '-c', 'mcp_servers.board.bearer_token_env_var="SMITH_BOARD_TOKEN"',
      ...extraServerOverrides(request.extraMcpServers || [], env),
      ...offOverrides(request, await this.serverKinds(request)),
      request.prompt
    ];
    let answer = '';
    let failure = '';
    let usage: TurnResult['usage'];
    const res = await runCli(this.getBinaryPath(), args, {
      cwd: request.cwd,
      timeoutMs: 0,
      env,
      signal: request.signal,
      onLine: onEvents(event => {
        const { item } = event;
        if (event.type === 'error') {
          // It says so each time the model does not answer, and tries again.
          request.onActivity?.({ text: brief(String(event.message)), problem: true });
        } else if (event.type === 'turn.failed') {
          failure = String(event.error?.message || 'Codex reported an error');
        } else if (event.type === 'turn.completed') {
          usage = tokenUsage(event.usage);
        } else if (item?.type === 'agent_message') {
          answer = String(item.text || '').trim() || answer;
          request.onActivity?.({ text: brief(answer) });
        } else {
          const text = item && describeItem(item, request.cwd);
          request.onActivity?.(text ? { text } : {});
        }
        return false;
      })
    });
    return { ...plainResult('Codex', { ...res, stdout: answer || res.stdout, stderr: failure || res.stderr, code: res.code || (failure ? 1 : 0) }), ...(usage ? { usage } : {}) };
  }
}

/** What an item of the event stream says the agent does; nothing for one that is no step. */
function describeItem(item: any, cwd: string): string | undefined {
  switch (item.type) {
    case 'reasoning': return 'Thinking';
    // The command comes with the shell that runs it: /bin/zsh -lc 'npm test'.
    case 'command_execution': return describeTool('shell', { command: String(item.command).replace(/^\S*sh -l?c (['"])([\s\S]*)\1$/, '$2') }, cwd);
    case 'mcp_tool_call': return describeTool(String(item.tool), item.arguments, cwd);
    case 'file_change': return describeTool('edit', { path: item.changes?.[0]?.path }, cwd);
    case 'web_search': return describeTool('search', { query: item.query }, cwd);
  }
}

/** Codex counts cached tokens as part of the input. */
function tokenUsage(u: any): TurnResult['usage'] {
  if (!u) return undefined;
  const count = (key: string) => Number(u[key] || 0);
  const cached = count('cached_input_tokens') + count('cache_write_input_tokens');
  return {
    inputTokens: Math.max(0, count('input_tokens') - cached),
    outputTokens: count('output_tokens'),
    cachedTokens: cached,
    reasoningTokens: count('reasoning_output_tokens'),
    totalTokens: count('input_tokens') + count('output_tokens')
  };
}

/**
 * Codex reads MCP servers from config.toml; `-c key=value` overrides take TOML values. JSON
 * strings and string arrays are valid TOML, and an inline table carries the environment.
 * Values passed this way are visible in the process list, like the rest of the arguments.
 */
export function extraServerOverrides(servers: ResolvedServer[], environment: Record<string, string> = {}): string[] {
  const out: string[] = [];
  for (const s of servers) {
    if (s.id === 'board' || !/^[A-Za-z0-9_-]+$/.test(s.id)) continue;
    if (s.transport === 'http') {
      out.push('-c', `mcp_servers.${s.id}.url=${JSON.stringify(s.url)}`);
      const headers = Object.entries(s.headers || {}).map(([key, value], index) => {
        const variable = `SMITH_MCP_${s.id.replace(/-/g, '_')}_${index}`;
        environment[variable] = value;
        return `${JSON.stringify(key)}=${JSON.stringify(variable)}`;
      });
      if (headers.length) out.push('-c', `mcp_servers.${s.id}.env_http_headers={${headers.join(',')}}`);
      continue;
    }
    out.push('-c', `mcp_servers.${s.id}.command=${JSON.stringify(s.command)}`);
    out.push('-c', `mcp_servers.${s.id}.args=${JSON.stringify(s.args || [])}`);
    if (s.env && Object.keys(s.env).length > 0) {
      const table = Object.entries(s.env).map(([k, v]) => `${JSON.stringify(k)}=${JSON.stringify(v)}`).join(',');
      out.push('-c', `mcp_servers.${s.id}.env={${table}}`);
    }
  }
  return out;
}

/**
 * Overrides for one run that leave out what the session does not use. Codex refuses to start on
 * an override that makes no complete server: `enabled` alone is not enough for one that a plugin
 * brings, the kind must match one in config.toml, and one that is gone must not be named.
 */
export function offOverrides(request: Pick<TurnRequest, 'off' | 'extraMcpServers'>, kinds: Map<string, string>): string[] {
  const off = switchedOff(request);
  const out = off.mcpServers
    .filter(name => kinds.has(name) && /^[A-Za-z0-9_-]+$/.test(name))
    .flatMap(name => ['-c', `mcp_servers.${name}={${kinds.get(name) === 'stdio' ? 'command="true"' : 'url="http://127.0.0.1"'},enabled=false}`]);
  if (off.skills.length > 0) out.push('-c', `skills.config=[${off.skills.map(name => `{name=${JSON.stringify(name)},enabled=false}`).join(',')}]`);
  return out;
}

export function plainResult(name: string, res: { stdout: string; stderr: string; code: number; spawnError?: string }): TurnResult {
  const text = res.stdout.trim();
  if (res.code === 0) return { ok: true, text };
  return { ok: false, text, error: lastWords(res.spawnError || res.stderr) || lastWords(text) || `${name} exited with code ${res.code}` };
}

export const codexAdapter = new CodexAdapter();
