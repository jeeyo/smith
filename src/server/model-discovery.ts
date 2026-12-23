import os from 'node:os';
import { AgentId, DiscoveredModel } from '../shared/types.ts';
import { runCli } from './process-utils.ts';
import { askCodex } from './cli-tools.ts';
import { getAgentAdapter } from './adapters/index.ts';
import { ClaudeAdapter } from './adapters/claude.adapter.ts';

/**
 * The models each installed CLI offers, as the CLI itself lists them. Smith names no model: if a
 * CLI does not answer it has no list, and the user types the model.
 */
export class ModelDiscoveryEngine {
  private discoveredModels: Map<string, DiscoveredModel> = new Map();
  private lastRefreshedAt: number = 0;
  private refreshing: Promise<DiscoveredModel[]> | null = null;

  constructor() {
    this.refreshModels();
  }

  /** Asks the CLIs again. Callers during a refresh share it. */
  refreshModels(): Promise<DiscoveredModel[]> {
    this.refreshing ??= this.discover().finally(() => { this.refreshing = null; });
    return this.refreshing;
  }

  /** Resolves once no refresh is running, so that a client never sees a half-filled list. */
  async settled(): Promise<void> {
    await this.refreshing;
  }

  private async discover(): Promise<DiscoveredModel[]> {
    this.discoveredModels.clear();

    await Promise.allSettled([
      this.discoverCodexModels(),
      this.discoverClaudeModels(),
      this.discoverOpenCodeModels(),
      this.discoverCursorModels()
    ]);

    this.lastRefreshedAt = Date.now();
    return this.getModels();
  }

  private async discoverCodexModels() {
    const adapter = getAgentAdapter('codex');
    if (!adapter.isInstalled()) return;
    const answer = await askCodex(adapter.getBinaryPath(), os.tmpdir(), 'model/list', { limit: 200 });
    for (const m of answer?.data || []) {
      if (m.hidden || !m.id) continue;
      this.discoveredModels.set(`codex:${m.id}`, { id: m.id, name: m.displayName || m.id, agentId: 'codex', provider: 'OpenAI', source: 'cli-probe', isDefault: m.isDefault === true });
    }
  }

  private async discoverClaudeModels() {
    const adapter = new ClaudeAdapter();
    if (!adapter.isInstalled()) return;
    for (const m of await adapter.listModels()) {
      this.discoveredModels.set(`claude:${m.id}`, { ...m, agentId: 'claude', provider: 'Anthropic', source: 'cli-probe' });
    }
  }

  private async discoverOpenCodeModels() {
    // Only discover models configured in opencode CLI if installed
    const adapter = getAgentAdapter('opencode');
    if (!adapter.isInstalled()) return;

    // It prints one "provider/model" per line. A private server answers even if the shared one cannot start.
    const res = await runCli(adapter.getBinaryPath(), ['models', '--standalone'], { timeoutMs: 15_000 });
    if (res.code !== 0) return;
    for (const line of res.stdout.split('\n')) {
      const id = line.trim();
      if (!/^[\w.@-]+\/[\w.:@/-]+$/.test(id)) continue;
      this.discoveredModels.set(`opencode:${id}`, {
        id,
        name: id,
        agentId: 'opencode',
        provider: id.split('/')[0],
        source: 'cli-probe'
      });
    }
  }

  private async discoverCursorModels() {
    const adapter = getAgentAdapter('cursor');
    if (!adapter.isInstalled()) return;

    // `cursor-agent models` prints "<id> - <name>", tagged "(current, default)" where it applies.
    const res = await runCli(adapter.getBinaryPath(), ['models'], { timeoutMs: 15000 });
    if (res.code === 0) {
      for (const line of res.stdout.split('\n')) {
        const m = line.trim().match(/^([\w.:@/\[\]=,-]+) - (.+?)(?: \(([^)]*)\))?$/);
        if (!m) continue;
        this.discoveredModels.set(`cursor:${m[1]}`, {
          id: m[1],
          name: m[2],
          agentId: 'cursor',
          provider: 'Cursor',
          source: 'cli-probe',
          isDefault: /\bdefault\b/.test(m[3] || '')
        });
      }
    }
  }

  getModels(agentId?: AgentId): DiscoveredModel[] {
    const all = Array.from(this.discoveredModels.values());
    if (!agentId) return all;
    return all.filter(m => m.agentId === agentId);
  }

  registerCustomModel(model: DiscoveredModel) {
    this.discoveredModels.set(`${model.agentId}:${model.id}`, model);
  }

  getLastRefreshedAt(): number {
    return this.lastRefreshedAt;
  }
}

export const modelDiscoveryEngine = new ModelDiscoveryEngine();
