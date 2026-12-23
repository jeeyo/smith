import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.ts';
import { AgentId, DiscoveredModel } from '../shared/types.ts';
import { runCli } from './process-utils.ts';
import { getAgentAdapter } from './adapters/index.ts';
import { ClaudeAdapter } from './adapters/claude.adapter.ts';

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
    const codexCachePath = path.join(config.homeDir, '.codex', 'models_cache.json');
    if (fs.existsSync(codexCachePath)) {
      try {
        const raw = fs.readFileSync(codexCachePath, 'utf-8');
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed.models)) {
          for (const m of parsed.models) {
            const id = m.slug || m.id;
            this.discoveredModels.set(`codex:${id}`, {
              id,
              name: m.display_name || m.slug || id,
              agentId: 'codex',
              provider: 'OpenAI',
              source: 'cache',
              isDefault: id === 'gpt-6.1-sol' || id === 'o3-mini',
              capabilities: {
                reasoning: Array.isArray(m.supported_reasoning_levels) && m.supported_reasoning_levels.length > 0,
                speed: m.additional_speed_tiers?.includes('fast') ? 'fast' : 'balanced'
              }
            });
          }
        }
      } catch {
        // Fallback below
      }
    }

    // Default presets if cache empty
    const codexDefaults = ['gpt-6.1-sol', 'o3-mini', 'o1', 'gpt-4o', 'gpt-4.5'];
    for (const id of codexDefaults) {
      if (!this.discoveredModels.has(`codex:${id}`)) {
        this.discoveredModels.set(`codex:${id}`, {
          id,
          name: id.toUpperCase(),
          agentId: 'codex',
          provider: 'OpenAI',
          source: 'cli-probe',
          isDefault: id === 'gpt-6.1-sol'
        });
      }
    }
  }

  private async discoverClaudeModels() {
    const adapter = new ClaudeAdapter();
    let models = adapter.isInstalled() ? await adapter.listModels() : [];
    if (!models.length) {
      // Claude Code's own names for the latest of each line, which do not go out of date.
      models = ['opus', 'sonnet', 'haiku', 'fable'].map(id => ({ id, name: `Claude ${id[0].toUpperCase()}${id.slice(1)} (latest)`, isDefault: id === 'opus' }));
    }
    for (const m of models) {
      this.discoveredModels.set(`claude:${m.id}`, { ...m, agentId: 'claude', provider: 'Anthropic', source: 'cli-probe' });
    }
  }

  private async discoverOpenCodeModels() {
    // Only discover models configured in opencode CLI if installed
    const adapter = getAgentAdapter('opencode');
    if (!adapter.isInstalled()) return;

    // `opencode models` prints one "provider/model" per line.
    const res = await runCli(adapter.getBinaryPath(), ['models'], { timeoutMs: 8000 });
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
    if (!this.discoveredModels.has('cursor:auto')) {
      this.discoveredModels.set('cursor:auto', { id: 'auto', name: 'Auto', agentId: 'cursor', provider: 'Cursor', source: 'cli-probe', isDefault: res.code !== 0 });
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
