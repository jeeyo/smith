import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it, expect } from 'vitest';
import { config } from '../src/server/config.ts';
import { ModelDiscoveryEngine } from '../src/server/model-discovery.ts';

const real = { ...config.agentBinaries };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smith-models-'));
afterEach(() => { config.agentBinaries = { ...real }; });

/** Stands in for `codex app-server`. */
const CODEX = `#!${process.execPath}
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { id, method } = JSON.parse(line);
  if (method === 'initialize') console.log(JSON.stringify({ id, result: {} }));
  if (method === 'model/list') console.log(JSON.stringify({ id, result: { data: [
    { id: 'new-a', displayName: 'New A', hidden: false, isDefault: false },
    { id: 'new-b', displayName: 'New B', hidden: false, isDefault: true },
    { id: 'internal', displayName: 'Internal', hidden: true, isDefault: false }
  ] } }));
});
`;

describe('ModelDiscoveryEngine', () => {
  const useOnly = (binaries: Record<string, string>) => {
    const missing = path.join(dir, 'missing');
    config.agentBinaries = { claude: missing, codex: missing, opencode: missing, cursor: missing, ...binaries };
  };

  it('offers what Codex lists, with its default and without what it hides', async () => {
    const codex = path.join(dir, 'codex');
    fs.writeFileSync(codex, CODEX, { mode: 0o700 });
    useOnly({ codex });
    const engine = new ModelDiscoveryEngine();
    await engine.settled();
    expect(engine.getModels('codex').map(m => [m.id, m.name, m.isDefault])).toEqual([['new-a', 'New A', false], ['new-b', 'New B', true]]);
  });

  it('names no model of its own', async () => {
    useOnly({});
    const engine = new ModelDiscoveryEngine();
    expect(await engine.refreshModels()).toEqual([]);
  });

  it('allows registering custom experimental models', () => {
    const engine = new ModelDiscoveryEngine();
    engine.registerCustomModel({ id: 'custom-expert-v1', name: 'Custom Domain Expert', agentId: 'claude', provider: 'Internal', source: 'custom' });
    expect(engine.getModels('claude').some(m => m.id === 'custom-expert-v1')).toBe(true);
  });
});
