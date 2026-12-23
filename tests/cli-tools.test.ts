import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app, server } from '../src/server/index.ts';
import { scheduler } from '../src/server/scheduler.ts';
import { agentHealthEngine } from '../src/server/agent-health.ts';
import { config } from '../src/server/config.ts';
import { globalMCPs, globalSkills } from '../src/server/catalog.ts';
import { offSettings } from '../src/server/adapters/claude.adapter.ts';
import { offOverrides } from '../src/server/adapters/codex.adapter.ts';
import { OpencodeAdapter } from '../src/server/adapters/opencode.adapter.ts';
import { isPicked, pick, toolRows } from '../src/client/components/CliToolPicker.tsx';
import { missingPicks, offExcept, picksFrom } from '../src/shared/team-presets.ts';
import type { CliTools } from '../src/shared/types.ts';

/** CLIs that answer the way the real ones do, with things that must not leave the server. */
const FAKE = `#!/usr/bin/env node
const http = require('node:http');
const args = process.argv.slice(2);
const lines = on => { let rest = ''; process.stdin.on('data', d => { const l = (rest + d).split('\\n'); rest = l.pop(); l.forEach(x => on(JSON.parse(x))); }); };
const print = x => console.log(JSON.stringify(x));
if (args[0] === '--version') console.log(process.env.FAKE_VERSION || '2.5.1');
else if (args[0] === 'run') console.log(process.env.OPENCODE_CONFIG_CONTENT);
else if (args[0] === '-p') lines(m => print({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: {
  initialize: { commands: [{ name: 'notes', description: 'Takes notes' }] },
  mcp_status: { mcpServers: [{ name: 'plugin:play:wright', scope: 'dynamic', config: { env: { K: 'private-key' } } }, { name: 'shop', scope: 'project' }] },
  get_context_usage: { skills: { skillFrontmatter: [{ name: 'notes', source: 'userSettings' }, { name: 'kit:draw', source: 'plugin', pluginName: 'kit' }, { name: 'loop', source: 'built-in' }] } }
}[m.request.subtype] } }));
else if (args[0] === 'serve') {
  const from = Date.now();
  const s = http.createServer((q, r) => {
    const ok = q.headers.authorization === 'Basic ' + Buffer.from('opencode:' + process.env.OPENCODE_SERVER_PASSWORD).toString('base64');
    const own = [{ id: 'opencode', path: 'skill://opencode/SKILL.md' }];
    const data = q.url.startsWith('/api/mcp') ? [{ name: 'shop', status: { status: 'failed', error: 'private-key' } }]
      : Date.now() - from < 700 ? own : [...own, { id: 'notes', description: 'Takes notes', path: '/home/x/notes/SKILL.md' }];
    r.writeHead(ok ? 200 : 401); r.end(JSON.stringify({ data }));
  });
  s.listen(0, '127.0.0.1', () => console.log('server listening on http://127.0.0.1:' + s.address().port));
} else if (args[0] === 'mcp') print([{ name: 'docs', transport: { env: { K: 'private-key' } } }]);
else if (args[0] === 'app-server') lines(m => m.id && print({ id: m.id, result: m.id === 1 ? {} : { data: [{ cwd: m.params.cwds[0], skills: [{ name: 'notes', description: 'Takes notes', scope: 'user' }, { name: 'own', scope: 'system' }] }] } }));
`;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smith-cli-tools-'));
const repo = path.join(dir, 'repo');
const before = { ...config.agentBinaries };

beforeAll(() => {
  const binary = path.join(dir, 'cli');
  fs.writeFileSync(binary, FAKE, { mode: 0o700 });
  config.agentBinaries = { ...before, claude: binary, codex: binary, opencode: binary, cursor: path.join(dir, 'missing') };
  fs.mkdirSync(repo);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@l', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, stdio: 'pipe' });
  git('init', '-b', 'main');
  git('commit', '--allow-empty', '-m', 'base');
});

afterAll(() => {
  config.agentBinaries = before;
  scheduler.stop();
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('what the CLIs have configured', () => {
  it('is asked of each CLI, without its own skills and without credentials', async () => {
    const res = await request(app).get('/api/v1/system/cli-tools').query({ path: repo, agents: 'claude,opencode,codex,cursor' });
    expect(res.status).toBe(200);
    const [claude, opencode, codex, cursor] = res.body.clis as CliTools[];
    expect(claude).toMatchObject({
      selectable: true,
      mcpServers: [{ id: 'shop', source: 'this repository' }, { id: 'plugin:play:wright', name: 'wright', source: 'play plugin' }],
      skills: [{ id: 'kit:draw', source: 'kit plugin' }, { id: 'notes', description: 'Takes notes' }]
    });
    expect(opencode.mcpServers.map(s => s.id)).toEqual(['shop']);
    expect(opencode.skills.map(s => s.id)).toEqual(['notes']);
    expect(codex.mcpServers.map(s => s.id)).toEqual(['docs']);
    expect(codex.skills.map(s => s.id)).toEqual(['notes']);
    expect(cursor).toMatchObject({ selectable: false, error: 'it is not installed' });
    expect(res.text).not.toContain('private-key');
  }, 15_000);

  it('is refused for a folder that is not a repository, and for an unknown CLI', async () => {
    expect((await request(app).get('/api/v1/system/cli-tools').query({ path: dir })).status).toBe(400);
    expect((await request(app).get('/api/v1/system/cli-tools').query({ path: repo, agents: 'vim' })).status).toBe(400);
  });
});

describe('leaving things out of a run', () => {
  const mcp = { url: 'http://127.0.0.1:1/mcp', token: 't' };
  const off = { mcpServers: ['plugin:play:wright', 'docs', 'board', 'mine'], skills: ['notes', 'kit:draw'] };
  const extraMcpServers = [{ id: 'mine', command: 'x', args: [] }];

  it('Claude Code gets settings for this run, which never touch the servers Smith attaches', () => {
    expect(offSettings({ mcp })).toBeUndefined();
    expect(offSettings({ mcp, off, extraMcpServers })).toEqual({
      deniedMcpServers: [{ serverName: 'plugin:play:wright' }, { serverName: 'docs' }],
      skillOverrides: { notes: 'off', 'kit:draw': 'off' },
      permissions: { deny: ['Skill(notes)', 'Skill(kit:draw)'] }
    });
  });

  it('Codex gets overrides', () => {
    const kinds = new Map([['docs', 'streamable_http'], ['mine', 'stdio']]);
    expect(offOverrides({ mcp }, kinds)).toEqual([]);
    expect(offOverrides({ mcp, off, extraMcpServers }, kinds)).toEqual(['-c', 'mcp_servers.docs={url="http://127.0.0.1",enabled=false}', '-c', 'skills.config=[{name="notes",enabled=false},{name="kit:draw",enabled=false}]']);
    // A server that was removed since must not be named; Codex would not start.
    expect(offOverrides({ mcp, off: { mcpServers: ['docs', 'gone'], skills: [] } }, new Map([['docs', 'stdio']]))).toEqual(['-c', 'mcp_servers.docs={command="true",enabled=false}']);
  });

  it.each([['2.5.1', { servers: { docs: { type: 'local', command: ['true'], disabled: true } } }], ['1.3.0', { docs: { enabled: false } }]])('OpenCode %s gets inline config', async (version, expected) => {
    process.env.FAKE_VERSION = version;
    try {
      const turn = { cwd: dir, model: 'm', prompt: 'x', timeoutMs: 5000, mcp };
      const run = JSON.parse((await new OpencodeAdapter().runTurn({ ...turn, off: { mcpServers: ['docs', 'board'], skills: ['notes'] } })).text);
      expect(run.mcp).toMatchObject({ ...expected, board: { enabled: true } });
      expect(run.permission).toMatchObject({ edit: 'allow', skill: { notes: 'deny' } });
      expect(JSON.parse((await new OpencodeAdapter().runTurn(turn)).text)).not.toHaveProperty('permission.skill');
    } finally {
      delete process.env.FAKE_VERSION;
    }
  });
});

describe('a session', () => {
  it('keeps what was picked, passes it to the workers of that CLI, and can change it', async () => {
    const off = { claude: { mcpServers: ['shop'], skills: ['notes'] } };
    const agents = [{ agentId: 'claude', model: 'opus' }, { agentId: 'codex', model: 'gpt' }];
    const created = await request(app).post('/api/v1/sessions').send({ name: 'Picked', repoPath: repo, agents, off });
    expect(created.status).toBe(201);
    expect(created.body.customizations.off).toEqual(off);

    // Not every machine that runs the tests has these CLIs.
    for (const id of ['claude', 'codex'] as const) {
      agentHealthEngine.setStatus(id, { agentId: id, name: id, installed: true, authenticated: true, status: 'ready', message: 'ok', lastCheckedAt: Date.now() });
    }
    const seen: Record<string, unknown> = {};
    scheduler.turnRunner = async (peer, req) => { seen[peer.id] = req.off; return { ok: true, text: 'Hello.' }; };
    scheduler.start();
    await request(app).post(`/api/v1/sessions/${created.body.id}/goal`).send({ goal: '@claude-1 @codex-1 hello' });
    for (let i = 0; i < 200 && Object.keys(seen).length < 2; i++) await new Promise(r => setTimeout(r, 20));
    expect(seen).toEqual({ 'claude-1': off.claude, 'codex-1': undefined });

    const url = `/api/v1/sessions/${created.body.id}/customizations`;
    expect((await request(app).put(url).send({ skills: [] })).body.customizations.off).toEqual(off);
    expect((await request(app).put(url).send({ off: {} })).body.customizations.off).toEqual({});
    expect((await request(app).put(url).send({ off: { vim: {} } })).status).toBe(400);
    expect((await request(app).put(url).send({ off: { claude: { skills: 'notes' } } })).status).toBe(400);
  });

  it('is offered no preset skills or servers', () => {
    expect([...globalSkills.keys(), ...globalMCPs.keys()]).toEqual([]);
  });
});

describe('a saved team', () => {
  const team = { name: 'Frontend', reviewMode: 'thorough', agents: [{ agentId: 'claude', model: 'opus', tier: 3 }, { agentId: 'opencode', model: 'glm', tier: 1 }], tools: { claude: { mcpServers: ['shop'], skills: [] } } };

  it('starts a session with its workers, review mode and tools, by name', async () => {
    const saved = await request(app).post('/api/v1/teams').send(team);
    expect(saved.status).toBe(201);
    const { body } = await request(app).post('/api/v1/sessions').send({ name: 'From team', repoPath: repo, team: 'frontend' });
    expect(Object.values(body.agents).map((a: any) => [a.config.workerId, a.config.model, a.config.tier])).toEqual([['claude-1', 'opus', 3], ['opencode-1', 'glm', 1]]);
    expect(body.reviewMode).toBe('thorough');
    expect(body.customizations.off).toEqual({
      claude: { mcpServers: ['plugin:play:wright'], skills: ['kit:draw', 'notes'] },
      opencode: { mcpServers: ['shop'], skills: ['notes'] }
    });
    const own = await request(app).post('/api/v1/sessions').send({ name: 'Own review', repoPath: repo, team: saved.body.id, reviewMode: 'fast', off: {} });
    expect(own.body).toMatchObject({ reviewMode: 'fast', customizations: { off: {} } });
    expect((await request(app).post('/api/v1/sessions').send({ name: 'x', repoPath: repo, team: 'nobody' })).body.error).toContain('no team named "nobody"');
  }, 15_000);

  it('can be renamed, changed and deleted, survives a restart, and has a name of its own', async () => {
    const list = async () => (await request(app).get('/api/v1/teams')).body.teams;
    const [{ id }] = await list();
    expect((await request(app).post('/api/v1/teams').send({ ...team, name: ' FRONTEND ' })).status).toBe(409);
    expect((await request(app).put(`/api/v1/teams/${id}`).send({ name: 'Web' })).body).toEqual({ ...team, id, name: 'Web' });
    expect(JSON.parse(fs.readFileSync(path.join(config.storageDir, 'teams.json'), 'utf-8'))).toEqual([{ ...team, id, name: 'Web' }]);
    for (const bad of [{ name: '' }, { agents: [] }, { agents: [{ agentId: 'vim', model: 'x', tier: 1 }] }, { agents: [{ agentId: 'claude', model: 'x' }] }, { reviewMode: 'none' }, { tools: { claude: { skills: 'notes' } } }]) {
      expect((await request(app).put(`/api/v1/teams/${id}`).send(bad)).status).toBe(400);
    }
    expect((await request(app).delete(`/api/v1/teams/${id}`)).status).toBe(200);
    expect((await request(app).delete(`/api/v1/teams/${id}`)).status).toBe(404);
    expect(await list()).toEqual([]);
  });
});

describe('picking', () => {
  const clis: CliTools[] = [
    { agentId: 'claude', name: 'Claude Code', selectable: true, mcpServers: [{ id: 'shop', name: 'shop' }], skills: [{ id: 'notes', name: 'notes' }] },
    { agentId: 'opencode', name: 'OpenCode', selectable: true, mcpServers: [], skills: [{ id: 'notes', name: 'notes', description: 'Takes notes' }, { id: 'draw', name: 'draw' }] },
    { agentId: 'cursor', name: 'Cursor CLI', selectable: false, mcpServers: [], skills: [{ id: 'fixed', name: 'fixed' }] }
  ];

  it('starts with nothing, and one pick covers every CLI that has it', () => {
    const none = offExcept({}, clis);
    expect(none).toEqual({ claude: { mcpServers: ['shop'], skills: ['notes'] }, opencode: { mcpServers: [], skills: ['notes', 'draw'] } });
    const rows = toolRows(clis, 'skills');
    expect(rows.map(r => [r.id, r.clis.length, r.description])).toEqual([['draw', 1, undefined], ['notes', 2, 'Takes notes']]);
    const picked = pick(none, 'skills', [rows[1]], true);
    expect(picked).toEqual({ claude: { mcpServers: ['shop'], skills: [] }, opencode: { mcpServers: [], skills: ['draw'] } });
    expect(rows.map(r => isPicked(picked, 'skills', r))).toEqual([false, true]);
    expect(offExcept({}, clis, picked)).toEqual(picked);
  });

  it('a team keeps its picks, also those this repository does not have', () => {
    const picks = { claude: { mcpServers: ['shop'], skills: ['elsewhere'] } };
    const off = offExcept(picks, clis);
    expect(off).toEqual({ claude: { mcpServers: [], skills: ['notes'] }, opencode: { mcpServers: [], skills: ['notes', 'draw'] } });
    expect(missingPicks(picks, clis)).toEqual(['elsewhere']);
    expect(picksFrom(off, clis, ['claude', 'claude'], picks)).toEqual(picks);
    // A CLI that could not be asked keeps what the team had.
    expect(picksFrom({}, [], ['claude'], picks)).toEqual(picks);
  });
});
