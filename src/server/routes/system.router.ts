import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { config, publicConfig } from '../config.ts';
import { modelDiscoveryEngine } from '../model-discovery.ts';
import { costEngine } from '../cost-engine.ts';
import { agentHealthEngine } from '../agent-health.ts';
import { ptyManager } from '../pty-manager.ts';
import { VERSION } from '../version.ts';
import { findOnPath } from '../process-utils.ts';
import { HARNESSES, getAgentAdapter, isHarness } from '../adapters/index.ts';
import { scheduler } from '../scheduler.ts';
import { listBranches, listFolders, localPath } from '../workspace.ts';
import { listCliTools } from '../cli-tools.ts';

export const systemRouter = Router();

systemRouter.get('/system/folders', (req, res) => {
  try { res.json(listFolders(typeof req.query.path === 'string' ? req.query.path : undefined, req.query.hidden === 'true')); }
  catch (err: any) { res.status(400).json({ error: `Could not open folder: ${err.message}` }); }
});

systemRouter.get('/system/branches', async (req, res) => {
  try {
    if (typeof req.query.path !== 'string' || !req.query.path.trim()) return res.status(400).json({ error: 'Repository path is required.' });
    res.json(await listBranches(req.query.path));
  } catch (err: any) { res.status(400).json({ error: err.message }); }
});

/** The MCP servers and skills the user's agent CLIs have in a repository, for picking among them. */
systemRouter.get('/system/cli-tools', async (req, res) => {
  try {
    if (typeof req.query.path !== 'string' || !req.query.path.trim()) return res.status(400).json({ error: 'Repository path is required.' });
    const repo = localPath(req.query.path.trim());
    await listBranches(repo); // Refuses anything that is not a repository.
    const asked = typeof req.query.agents === 'string' ? req.query.agents.split(',').filter(Boolean) : HARNESSES.filter(h => getAgentAdapter(h).isInstalled());
    const unknown = asked.find(h => !isHarness(h));
    if (unknown) return res.status(400).json({ error: `Unknown CLI: ${unknown}` });
    res.json({ clis: await listCliTools(Array.from(new Set(asked)).filter(isHarness), repo, req.query.refresh === 'true') });
  } catch (err: any) { res.status(400).json({ error: err.message }); }
});


systemRouter.get('/system/pty', (_req, res) => {
  res.json({ terminals: ptyManager.list() });
});

/** `command` is another shell than the user's; `run` is a command to start with. */
systemRouter.post('/system/pty/create', async (req, res) => {
  const { command, cwd, run } = req.body || {};
  if (command !== undefined && typeof command !== 'string') {
    return res.status(400).json({ error: 'command must be a string' });
  }
  if (run !== undefined && typeof run !== 'string') return res.status(400).json({ error: 'run must be a string' });
  const targetCwd = typeof cwd === 'string' && cwd ? cwd : config.homeDir;
  if (!fs.existsSync(targetCwd) || !fs.statSync(targetCwd).isDirectory()) {
    return res.status(400).json({ error: `cwd does not exist: ${targetCwd}` });
  }
  const ptyId = `pty-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`;
  res.json(await ptyManager.createPTY(ptyId, targetCwd, { shell: command, run }));
});

systemRouter.delete('/system/pty/:ptyId', (req, res) => {
  ptyManager.terminatePTY(req.params.ptyId);
  res.json({ status: 'terminated', ptyId: req.params.ptyId });
});

systemRouter.get('/health', (_req, res) => {
  res.json({
    status: 'healthy',
    version: VERSION,
    uptime: process.uptime(),
    timestamp: Date.now(),
    agents: agentHealthEngine.getAll(),
    agentBinaries: config.agentBinaries,
    git: { path: config.gitPath }
  });
});

systemRouter.get('/system/agents/status', async (req, res) => {
  const force = req.query.refresh === 'true';
  const agents = force ? await agentHealthEngine.probeAll() : agentHealthEngine.getAll();
  // A CLI that was logged out may be usable again; let waiting goals pick up.
  if (force) scheduler.pokeAll();
  res.json({ count: Object.keys(agents).length, agents });
});

systemRouter.get('/system/info', (_req, res) => {
  res.json({
    appName: 'Smith',
    version: VERSION,
    platform: process.platform,
    arch: process.arch,
    nodeVersion: process.version,
    supportedAgents: HARNESSES,
    protocols: ['MCP (Model Context Protocol) over HTTP for the shared board']
  });
});

systemRouter.get('/system/models', (req, res) => {
  const agentId = req.query.agentId as string;
  const models = modelDiscoveryEngine.getModels(agentId);
  res.json({ lastRefreshedAt: modelDiscoveryEngine.getLastRefreshedAt(), count: models.length, models });
});

systemRouter.post('/system/models/refresh', async (_req, res) => {
  const models = await modelDiscoveryEngine.refreshModels();
  res.json({ status: 'refreshed', lastRefreshedAt: modelDiscoveryEngine.getLastRefreshedAt(), count: models.length, models });
});

systemRouter.get('/system/pricing', (_req, res) => {
  res.json({ currency: 'USD', rates: costEngine.getPricing() });
});

systemRouter.put('/system/pricing', (req, res) => {
  const { model, pricing } = req.body || {};
  if (!model || !pricing) {
    return res.status(400).json({ error: 'model and pricing object required' });
  }
  costEngine.setPricingOverride(model, pricing);
  res.json({ status: 'updated', model, pricing });
});

systemRouter.get('/system/config', (_req, res) => {
  res.json(publicConfig());
});

systemRouter.put('/system/config', (req, res) => {
  config.saveConfig(req.body || {});
  agentHealthEngine.probeAll().then(() => scheduler.pokeAll()).catch(() => {});
  res.json({ status: 'saved', config: publicConfig() });
});

systemRouter.post('/system/config/probe-binary', (req, res) => {
  const { binaryPath } = req.body || {};
  if (!binaryPath || typeof binaryPath !== 'string') {
    return res.status(400).json({ error: 'binaryPath required' });
  }

  if (fs.existsSync(binaryPath)) {
    try {
      const stat = fs.statSync(binaryPath);
      return res.json({ exists: true, isExecutable: stat.isFile(), resolvedPath: path.resolve(binaryPath) });
    } catch {}
  }

  // PATH resolution without a shell: binaryPath is caller-supplied.
  const resolved = findOnPath(binaryPath);
  if (resolved) {
    return res.json({ exists: true, isExecutable: true, resolvedPath: resolved });
  }
  res.json({ exists: false, isExecutable: false, resolvedPath: binaryPath });
});
