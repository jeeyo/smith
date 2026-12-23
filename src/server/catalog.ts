import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.ts';
import { CustomMCPServer, SessionCustomizations, Skill } from '../shared/types.ts';

/**
 * The skills and MCP servers added in Smith, which a session can switch on, and the one place
 * that works out what actually applies to a given worker's turn. They are saved in
 * ~/.smith/catalog.json. What the user configured in the agent CLIs is in cli-tools.ts.
 */

const catalogFile = path.join(config.storageDir, 'catalog.json');

function loadAdded(): { skills: Skill[]; mcpServers: CustomMCPServer[] } {
  try {
    const raw = JSON.parse(fs.readFileSync(catalogFile, 'utf-8'));
    return {
      skills: Array.isArray(raw.skills) ? raw.skills : [],
      mcpServers: Array.isArray(raw.mcpServers) ? raw.mcpServers : []
    };
  } catch {
    return { skills: [], mcpServers: [] };
  }
}

const added = loadAdded();

export const globalSkills: Map<string, Skill> = new Map(added.skills.map(s => [s.id, s]));
export const globalMCPs: Map<string, CustomMCPServer> = new Map(added.mcpServers.map(s => [s.id, s]));

function saveAdded() {
  const data = { skills: Array.from(globalSkills.values()), mcpServers: Array.from(globalMCPs.values()) };
  const tmp = `${catalogFile}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, catalogFile);
}

export const SAFE_ID = /^(?!__proto__$|constructor$|prototype$)[A-Za-z0-9_-]{1,64}$/;

export function addSkill(skill: Skill) {
  globalSkills.set(skill.id, skill);
  saveAdded();
}

export function addServer(server: CustomMCPServer) {
  globalMCPs.set(server.id, server);
  saveAdded();
}

// ---------------------------------------------------------------------------------------
// What applies to one worker
// ---------------------------------------------------------------------------------------

export interface ResolvedServer {
  id: string;
  command: string;
  args: string[];
  env?: Record<string, string>;
  transport?: 'stdio' | 'http';
  url?: string;
  headers?: Record<string, string>;
}

export interface ResolvedCustomizations {
  skills: Skill[];
  mcpServers: ResolvedServer[];
}

function appliesTo(custom: SessionCustomizations, key: string, peerId: string): boolean {
  const list = custom.targets?.[key];
  return !list || list.length === 0 || list.includes(peerId);
}

/** Inputs a server still needs, given the values saved for it. */
export function missingInputs(server: CustomMCPServer, values: Record<string, string> | undefined): string[] {
  return (server.inputs || []).filter(input => !(values?.[input.key] || '').trim()).map(input => input.label);
}

function fill(text: string, vars: Record<string, string>): string {
  return text.replace(/\$\{([A-Za-z0-9_]+)\}/g, (whole, key) => (key in vars ? vars[key] : whole));
}

/** The servers a session has on, with their saved values. */
export function serversInUse(custom: SessionCustomizations, peerId?: string): Array<{ server: CustomMCPServer; values?: Record<string, string> }> {
  const out = new Map<string, { server: CustomMCPServer; values?: Record<string, string> }>();
  for (const s of Object.values(custom.mcpServers || {})) {
    if (!s.enabled) continue;
    if (peerId && !appliesTo(custom, `mcp:${s.id}`, peerId)) continue;
    const base = globalMCPs.get(s.id);
    // Use the catalog's definition when there is one, so fixes to it reach existing sessions.
    out.set(s.id, { server: base ? { ...base, enabled: true } : s, values: s.values });
  }
  return Array.from(out.values());
}

/**
 * What one worker gets on one turn: the session's skills and servers, limited to the ones
 * that target this worker, with ${WORKDIR} and input values filled in. A server still missing an input is left out.
 */
export function resolveFor(custom: SessionCustomizations | undefined, peerId: string, workdir: string): ResolvedCustomizations {
  if (!custom) return { skills: [], mcpServers: [] };

  const skillIds = new Set<string>();
  for (const id of custom.skills || []) {
    if (appliesTo(custom, `skill:${id}`, peerId)) skillIds.add(id);
  }
  const skills = Array.from(skillIds)
    .map(id => globalSkills.get(id))
    .filter((s): s is Skill => !!s && s.enabled);

  const mcpServers: ResolvedServer[] = [];
  for (const { server, values } of serversInUse(custom, peerId)) {
    if (missingInputs(server, values).length > 0) continue;
    const vars = { ...(values || {}), WORKDIR: workdir };
    mcpServers.push({
      id: server.id,
      transport: server.transport || 'stdio',
      command: server.command,
      args: (server.args || []).map(a => fill(a, vars)),
      env: server.env ? Object.fromEntries(Object.entries(server.env).map(([k, v]) => [k, fill(v, vars)])) : undefined,
      url: server.url ? fill(server.url, vars) : undefined,
      headers: server.headers ? Object.fromEntries(Object.entries(server.headers).map(([k, v]) => [k, fill(v, vars)])) : undefined
    });
  }
  return { skills, mcpServers };
}

/** Problems that would stop a session's servers from starting, as messages for the user. */
export function customizationProblems(custom: SessionCustomizations): string[] {
  const problems: string[] = [];
  for (const { server, values } of serversInUse(custom)) {
    const missing = missingInputs(server, values);
    if (missing.length > 0) problems.push(`${server.name} needs: ${missing.join(', ')}.`);
  }
  for (const id of custom.skills || []) if (!globalSkills.has(id)) problems.push(`Unknown skill: ${id}.`);
  return problems;
}

// ---------------------------------------------------------------------------------------
// Keeping secrets out of API responses
// ---------------------------------------------------------------------------------------

export const SECRET_MASK = '••••••••';

export function maskServer(server: CustomMCPServer): CustomMCPServer {
  return {
    ...server,
    env: server.env ? Object.fromEntries(Object.entries(server.env).map(([key, value]) => [key, value.includes('${') ? value : SECRET_MASK])) : undefined,
    headers: server.headers ? Object.fromEntries(Object.entries(server.headers).map(([key, value]) => [key, value.includes('${') ? value : SECRET_MASK])) : undefined,
    oauth: server.oauth ? { ...server.oauth, clientSecret: server.oauth.clientSecret ? SECRET_MASK : undefined } : undefined
  };
}

/** Accept a third-party command or Streamable HTTP server, without executing it. */
export function serverDefinition(input: any): CustomMCPServer {
  if (!input || !SAFE_ID.test(String(input.id || '')) || ['board', 'smith'].includes(input.id)) throw new Error('Choose an id using letters, digits, "-" or "_"; board and smith are reserved.');
  const transport = input.transport === 'http' || input.url ? 'http' : 'stdio';
  if (!String(input.name || '').trim()) throw new Error('Server name is required.');
  if (transport === 'http') {
    const url = new URL(String(input.url || ''));
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) throw new Error('Use an HTTP(S) MCP endpoint without embedded credentials or a fragment.');
  } else if (typeof input.command !== 'string' || !input.command.trim()) throw new Error('A command is required for a stdio server.');
  if (input.args !== undefined && (!Array.isArray(input.args) || !input.args.every((arg: unknown) => typeof arg === 'string'))) throw new Error('Arguments must be a JSON array of strings.');
  for (const key of ['env', 'headers']) {
    const value = input[key];
    if (value !== undefined && (!value || typeof value !== 'object' || Array.isArray(value) || !Object.values(value).every(v => typeof v === 'string'))) throw new Error(`${key} must be a JSON object with string values.`);
  }
  const strings = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).map(([key, val]) => [key, String(val)])) : undefined;
  return {
    id: String(input.id), name: String(input.name).trim(), transport,
    command: transport === 'stdio' ? input.command.trim() : '',
    args: Array.isArray(input.args) ? input.args.map(String) : [], env: strings(input.env),
    url: transport === 'http' ? String(input.url) : undefined, headers: strings(input.headers),
    auth: input.auth === 'oauth' && transport === 'http' ? 'oauth' : 'none',
    oauth: input.oauth ? { clientId: input.oauth.clientId ? String(input.oauth.clientId) : undefined, clientSecret: input.oauth.clientSecret ? String(input.oauth.clientSecret) : undefined, scope: input.oauth.scope ? String(input.oauth.scope) : undefined } : undefined,
    description: String(input.description || ''), enabled: input.enabled === true,
    inputs: Array.isArray(input.inputs) ? input.inputs.filter((item: any) => item && SAFE_ID.test(String(item.key))).map((item: any) => ({ key: String(item.key), label: String(item.label || item.key), secret: !!item.secret, placeholder: item.placeholder ? String(item.placeholder) : undefined })) : undefined
  };
}

function secretKeys(serverId: string, server?: CustomMCPServer): Set<string> {
  const def = globalMCPs.get(serverId) || server;
  return new Set((def?.inputs || []).filter(i => i.secret).map(i => i.key));
}

/** A copy safe to send to the browser: secret values are replaced with a mask. */
export function maskCustomizations(custom: SessionCustomizations): SessionCustomizations {
  const mcpServers: Record<string, CustomMCPServer> = {};
  for (const [id, s] of Object.entries(custom.mcpServers || {})) {
    const secrets = secretKeys(id, s);
    mcpServers[id] = {
      ...maskServer(s),
      values: s.values
        ? Object.fromEntries(Object.entries(s.values).map(([k, v]) => [k, secrets.has(k) && v ? SECRET_MASK : v]))
        : undefined
    };
  }
  return { ...custom, mcpServers };
}

/** Keeps the stored secret wherever the browser sent back the mask unchanged. */
export function unmaskValues(
  incoming: Record<string, string> | undefined,
  stored: Record<string, string> | undefined
): Record<string, string> | undefined {
  if (!incoming) return stored;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(incoming)) {
    out[k] = v === SECRET_MASK ? stored?.[k] || '' : String(v ?? '');
  }
  return out;
}
