import fs from 'node:fs';
import path from 'node:path';
import { AgentHealthStatus } from '../../shared/types.ts';
import { HarnessId } from '../../shared/board.ts';
import { config } from '../config.ts';
import { findOnPath, runCli } from '../process-utils.ts';
import type { TurnRequest } from './types.ts';

const DEFAULT_BINARIES: Partial<Record<HarnessId, string>> = { cursor: 'cursor-agent' };

export function configuredBinary(harness: HarnessId): string {
  const custom = (config.agentBinaries?.[harness] || '').trim().replace(/^["']|["']$/g, '');
  return custom || DEFAULT_BINARIES[harness] || harness;
}

export function binaryInstalled(bin: string): boolean {
  return path.isAbsolute(bin) ? fs.existsSync(bin) : findOnPath(bin) !== null;
}

/** Health from `--version` alone: proves the CLI runs without spending any usage. */
export async function versionProbe(harness: HarnessId, name: string, bin: string, installHint: string): Promise<AgentHealthStatus> {
  if (!binaryInstalled(bin)) {
    return {
      agentId: harness,
      name,
      installed: false,
      binaryPath: bin,
      status: 'not_installed',
      message: `${name} was not found (${bin}).`,
      remediation: installHint,
      lastCheckedAt: Date.now()
    };
  }
  const res = await runCli(bin, ['--version'], { timeoutMs: 8000 });
  if (res.code !== 0) {
    return {
      agentId: harness,
      name,
      installed: true,
      binaryPath: bin,
      status: 'error',
      message: `${name} did not start: ${(res.stderr || res.stdout || `exit ${res.code}`).trim().slice(0, 200)}`,
      remediation: 'Check the binary path in App Settings.',
      lastCheckedAt: Date.now()
    };
  }
  const version = (res.stdout.trim().split('\n')[0] || '').replace(/^[^\d]*/, '').split(/\s/)[0];
  return {
    agentId: harness,
    name,
    installed: true,
    binaryPath: bin,
    version: version || undefined,
    // A missing login shows once a turn runs.
    status: 'ready',
    message: `${name} is installed${version ? ` (${version})` : ''}.`,
    lastCheckedAt: Date.now()
  };
}

/** The end of a failed CLI's output, where it says why it stopped. The user reads it; Smith does not interpret it. */
export function lastWords(output: string): string {
  return output.split('\n').map(l => l.trim()).filter(Boolean).slice(-12).join('\n').slice(-600);
}

/**
 * What a turn's CLI has to switch off. A server Smith attaches itself keeps its name: it
 * replaces the user's server of that name for this turn.
 */
export function switchedOff(request: Pick<TurnRequest, 'off' | 'extraMcpServers'>): { mcpServers: string[]; skills: string[] } {
  const ours = new Set(['board', ...(request.extraMcpServers || []).map(s => s.id)]);
  return { mcpServers: (request.off?.mcpServers || []).filter(name => !ours.has(name)), skills: request.off?.skills || [] };
}
