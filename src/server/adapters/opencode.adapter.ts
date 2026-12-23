import { AgentAdapter, TurnRequest, TurnResult } from './types.ts';
import { AgentHealthStatus } from '../../shared/types.ts';
import { HarnessId } from '../../shared/board.ts';
import { runCli } from '../process-utils.ts';
import { binaryInstalled, configuredBinary, switchedOff, versionProbe } from './shared.ts';
import { brief, describeTool, onEvents, retrying } from './activity.ts';
import { plainResult } from './codex.adapter.ts';

export class OpencodeAdapter implements AgentAdapter {
  readonly agentId: HarnessId = 'opencode';
  readonly name = 'OpenCode';

  getBinaryPath(): string {
    return configuredBinary('opencode');
  }

  isInstalled(): boolean {
    return binaryInstalled(this.getBinaryPath());
  }

  probeHealth(): Promise<AgentHealthStatus> {
    return versionProbe('opencode', this.name, this.getBinaryPath(), 'Install OpenCode, or set its path in App Settings.');
  }

  /**
   * `opencode run` with the board attached through inline config (OPENCODE_CONFIG_CONTENT),
   * which is merged over the user's own config for this run only.
   */
  async runTurn(request: TurnRequest): Promise<TurnResult> {
    const binary = this.getBinaryPath();
    const version = await runCli(binary, ['--version'], { timeoutMs: 8000 });
    const major = Number(version.stdout.match(/(?:^|\s)v?(\d+)\./)?.[1] || 1);
    const off = switchedOff(request);
    const inlineConfig = {
      mcp: {
        ...offServers(off.mcpServers, major),
        ...Object.fromEntries(
          (request.extraMcpServers || [])
            .filter(s => s.id !== 'board')
            .map(s => [s.id, s.transport === 'http' ? { type: 'remote', url: s.url, headers: s.headers || {}, oauth: false, enabled: true } : { type: 'local', command: [s.command, ...s.args], environment: s.env || {}, enabled: true }])
        ),
        board: {
          type: 'remote',
          url: request.mcp.url,
          enabled: true,
          oauth: false,
          headers: { Authorization: `Bearer ${request.mcp.token}` }
        }
      },
      permission: { edit: 'allow', bash: 'allow', webfetch: 'allow', ...(off.skills.length > 0 ? { skill: Object.fromEntries(off.skills.map(id => [id, 'deny'])) } : {}) }
    };
    // V2 normally reuses a background service, whose environment cannot receive this
    // turn's inline config or board token. A private server keeps concurrent turns apart.
    const flags = major >= 2 ? ['--standalone', '--auto'] : [];
    // What the agent says between its steps is progress; its answer is what follows the last one.
    let answer = '';
    let said = '';
    let failure = '';
    const res = await runCli(binary, ['run', ...flags, '--format', 'json', '--model', request.model, request.prompt], {
      cwd: request.cwd,
      timeoutMs: request.timeoutMs,
      env: { OPENCODE_CONFIG_CONTENT: JSON.stringify(inlineConfig) },
      signal: request.signal,
      onLine: onEvents(event => {
        const text = event.type === 'text' ? String(event.part?.text || '').trim() : '';
        if (text) {
          answer = answer ? `${answer}\n\n${text}` : text;
          said = answer;
          request.onActivity?.({ text: brief(text) });
        } else if (event.type === 'tool_use') {
          answer = '';
          request.onActivity?.({ text: describeTool(String(event.part?.tool), event.part?.state?.input, request.cwd) });
        } else if (event.type === 'retry') {
          request.onActivity?.({ text: retrying(event.error?.message, event.attempt), problem: true });
        } else if (event.type === 'error') {
          failure = String(event.error?.data?.message || event.error?.message || event.error?.name || 'OpenCode reported an error');
        } else {
          request.onActivity?.({});
        }
        return false;
      })
    });
    return plainResult('OpenCode', {
      ...res,
      stdout: answer || said || res.stdout,
      stderr: [res.stderr.trim(), failure].filter(Boolean).join('\n'),
      code: res.code || (failure && !answer ? 1 : 0)
    });
  }
}

/**
 * OpenCode 2 replaces a server's whole entry, so the entry that switches it off must be a
 * complete one; its command is never run. OpenCode 1 merges the single field.
 */
function offServers(names: string[], major: number): object {
  if (names.length === 0) return {};
  if (major < 2) return Object.fromEntries(names.map(name => [name, { enabled: false }]));
  return { servers: Object.fromEntries(names.map(name => [name, { type: 'local', command: ['true'], disabled: true }])) };
}

export const opencodeAdapter = new OpencodeAdapter();
