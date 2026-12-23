import { describe, it, expect, beforeEach } from 'vitest';
import { CostEngine } from '../src/server/cost-engine.ts';
import { TokenUsage } from '../src/shared/types.ts';

describe('CostEngine (USD Cost Accounting)', () => {
  let costEngine: CostEngine;

  beforeEach(() => {
    costEngine = new CostEngine();
  });

  const usage: TokenUsage = { inputTokens: 10_000, outputTokens: 2_000, cachedTokens: 1_000, reasoningTokens: 0, totalTokens: 13_000 };

  it('takes the cost the CLI reports, whatever the model', () => {
    const cost = costEngine.recordTurn('s', 'claude-1', 'a-model-released-tomorrow', usage, 0.0603);
    expect(cost).toEqual({ currency: 'USD', totalCostUsd: 0.0603, formattedTotal: '$0.06' });
  });

  it('counts tokens but no cost when the CLI reports none', () => {
    costEngine.recordTurn('s', 'claude-1', 'm', usage);
    expect(costEngine.getSessionCost('s')).toMatchObject({ totalTokens: 13_000, totalCostUsd: 0, formattedTotal: '$0.00' });
  });

  it('adds up the turns of a worker, also after its model changed', () => {
    costEngine.recordTurn('s', 'claude-1', 'opus', usage, 0.5);
    costEngine.recordTurn('s', 'claude-1', 'haiku', usage, 0.004);
    expect(costEngine.getSessionCost('s').byAgent['claude-1']).toMatchObject({ costUsd: 0.504, turnCount: 2 });
  });

  it('accumulates multiple turns across agents into session summary', () => {
    costEngine.recordTurn('sess-1', 'claude', 'claude-3-7-sonnet', {
      inputTokens: 5_000,
      outputTokens: 1_000,
      cachedTokens: 0,
      reasoningTokens: 0,
      totalTokens: 6_000
    }, 0.03, 'task-1');

    costEngine.recordTurn('sess-1', 'codex', 'o3-mini', {
      inputTokens: 10_000,
      outputTokens: 2_000,
      cachedTokens: 0,
      reasoningTokens: 0,
      totalTokens: 12_000
    }, 0.02, 'task-2');

    const summary = costEngine.getSessionCost('sess-1');

    expect(summary.sessionId).toBe('sess-1');
    expect(summary.currency).toBe('USD');
    expect(summary.totalCostUsd).toBe(0.05);
    expect(summary.totalTokens).toBe(18_000);
    expect(summary.byAgent['claude']).toBeDefined();
    expect(summary.byAgent['codex']).toBeDefined();
    expect(summary.byTask.length).toBe(2);
  });
});
