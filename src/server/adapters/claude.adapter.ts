import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AgentAdapter, TurnRequest, TurnResult } from './types.ts';
import { AgentHealthStatus } from '../../shared/types.ts';
import { HarnessId } from '../../shared/board.ts';
import { runCli } from '../process-utils.ts';
import { brief, describeTool, onEvents, retrying } from './activity.ts';
import { binaryInstalled, configuredBinary, detectNotLoggedIn, detectUsageLimit, switchedOff, versionProbe } from './shared.ts';

export class ClaudeAdapter implements AgentAdapter {
  readonly agentId: HarnessId = 'claude';
  readonly name = 'Claude Code';

  getBinaryPath(): string {
    return configuredBinary('claude');
  }

  isInstalled(): boolean {
    return binaryInstalled(this.getBinaryPath());
  }

  probeHealth(): Promise<AgentHealthStatus> {
    return versionProbe('claude', this.name, this.getBinaryPath(), 'Install Claude Code, or set its path in App Settings.');
  }

  /**
   * The models Claude Code offers for this account, from the handshake that opens a session.
   * No prompt is sent, so it costs nothing. Empty if the CLI cannot tell.
   */
  async listModels(): Promise<Array<{ id: string; name: string; isDefault: boolean }>> {
    const res = await runCli(
      this.getBinaryPath(),
      ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--strict-mcp-config', '--settings', JSON.stringify({ disableAllHooks: true })],
      { cwd: os.tmpdir(), timeoutMs: 15_000, input: `${JSON.stringify({ type: 'control_request', request_id: 'models', request: { subtype: 'initialize' } })}\n` }
    );
    for (const line of res.stdout.split('\n')) {
      try {
        const event = JSON.parse(line);
        const models = event.type === 'control_response' && event.response?.response?.models;
        if (!Array.isArray(models)) continue;
        // "default" repeats one of the others.
        const usual = models.find((m: any) => m.value === 'default')?.resolvedModel;
        const named = models.filter((m: any) => typeof m.value === 'string' && m.value && m.value !== 'default');
        const first = named.find((m: any) => usual && m.resolvedModel === usual);
        return named.map((m: any) => {
          // The description starts with the version: "Opus 5.5 · For complex work".
          const version = String(m.description || '').split(' · ')[0];
          return { id: m.value, name: `Claude ${/\d/.test(version) ? version : m.displayName || m.value} (${m.value})`, isDefault: m === first };
        });
      } catch {
        // Not an event.
      }
    }
    return [];
  }

  /**
   * `claude -p` with the board attached through --mcp-config. The prompt goes in on stdin:
   * --mcp-config takes several values, so a positional prompt after it would be read as one.
   */
  async runTurn(request: TurnRequest): Promise<TurnResult> {
    const configFile = path.join(os.tmpdir(), `smith-mcp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.json`);
    fs.writeFileSync(
      configFile,
      JSON.stringify({
        mcpServers: {
          ...Object.fromEntries(
            (request.extraMcpServers || []).filter(s => s.id !== 'board').map(s => [s.id, s.transport === 'http'
              ? { type: 'http', url: s.url, headers: s.headers || {} }
              : { command: s.command, args: s.args, env: s.env || {} }])
          ),
          board: { type: 'http', url: request.mcp.url, headers: { Authorization: `Bearer ${request.mcp.token}` } }
        }
      }),
      { mode: 0o600 }
    );

    const args = [
      '-p',
      '--model', request.model,
      '--output-format', 'stream-json',
      '--verbose',
      '--include-partial-messages',
      '--dangerously-skip-permissions',
      '--no-session-persistence',
      '--mcp-config', configFile
    ];
    const settings = offSettings(request);
    if (settings) args.push('--settings', JSON.stringify(settings));

    try {
      const res = await runCli(this.getBinaryPath(), args, {
        cwd: request.cwd,
        timeoutMs: 0,
        signal: request.signal,
        input: request.prompt,
        onLine: onEvents(event => this.follow(event, request))
      });
      if (res.aborted) return { ok: false, text: '', error: 'The turn was cancelled' };
      if (res.spawnError) return { ok: false, text: '', error: res.spawnError };
      return this.parse(res.code, res.stdout, res.stderr);
    } finally {
      try { fs.rmSync(configFile, { force: true }); } catch {}
    }
  }

  /** Reports what an event says about the turn. Only the closing result is kept. */
  private follow(event: any, { cwd, onActivity }: TurnRequest): void | false {
    if (event.type === 'result') return;
    if (event.type === 'assistant') {
      for (const block of event.message?.content || []) {
        if (block?.type === 'tool_use') onActivity?.({ text: describeTool(String(block.name), block.input, cwd) });
        else if (block?.type === 'text' && brief(block.text)) onActivity?.({ text: brief(block.text) });
      }
    } else if (event.type === 'system' && event.subtype === 'api_retry') {
      onActivity?.({ text: retrying([event.error_status, event.error].filter(Boolean).join(' '), event.attempt), problem: true });
    } else if (event.type === 'stream_event') {
      onActivity?.(event.event?.content_block?.type === 'thinking' ? { text: 'Thinking' } : {});
    } else if (event.type === 'user') {
      onActivity?.({});
    }
    return false;
  }

  private parse(code: number, stdout: string, stderr: string): TurnResult {
    let text = stdout.trim();
    let isError = code !== 0;
    let usage: TurnResult['usage'];
    let costUsd: number | undefined;

    try {
      const parsed = JSON.parse(stdout);
      const result = parsed;
      if (result && typeof result === 'object') {
        text = String(result.result ?? result.error ?? text);
        isError = isError || result.is_error === true;
        if (typeof result.total_cost_usd === 'number') costUsd = result.total_cost_usd;
        const u = result.usage;
        if (u) {
          const input = Number(u.input_tokens || 0);
          const output = Number(u.output_tokens || 0);
          const cached = Number(u.cache_read_input_tokens || 0) + Number(u.cache_creation_input_tokens || 0);
          usage = { inputTokens: input, outputTokens: output, cachedTokens: cached, reasoningTokens: 0, totalTokens: input + output + cached };
        }
      }
    } catch {
      // Not JSON: the CLI failed before producing a result.
    }

    if (!isError) return { ok: true, text, usage, costUsd };

    const combined = `${text}\n${stderr}`;
    const usageLimit = detectUsageLimit(combined);
    return {
      ok: false,
      text,
      usage,
      costUsd,
      usageLimit,
      notLoggedIn: !usageLimit && detectNotLoggedIn(combined),
      error: (text || stderr || `Claude Code exited with code ${code}`).trim().slice(0, 600)
    };
  }
}

/**
 * Settings for one run that leave out what the session does not use. A denied server is never
 * started. `skillOverrides` hides a skill but does not reach the ones plugins bring; for those
 * the deny rule refuses the skill when it is called.
 */
export function offSettings(request: Pick<TurnRequest, 'off' | 'mcp' | 'extraMcpServers'>): object | undefined {
  const off = switchedOff(request);
  if (off.mcpServers.length + off.skills.length === 0) return undefined;
  return {
    deniedMcpServers: off.mcpServers.map(serverName => ({ serverName })),
    skillOverrides: Object.fromEntries(off.skills.map(name => [name, 'off'])),
    permissions: { deny: off.skills.map(name => `Skill(${name})`) }
  };
}

export const claudeAdapter = new ClaudeAdapter();
