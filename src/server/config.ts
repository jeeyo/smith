import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import type { AppLevelConfig } from '../shared/types.ts';
import { findOnPath } from './process-utils.ts';

export interface AppConfig {
  port: number;
  host: string;
  /** Browser origins allowed besides loopback, as `scheme://host[:port]`. */
  allowedOrigins: string[];
  gitPath: string;
  defaultRepoPath?: string;
  agentBinaries: Record<string, string>;
  detectedBinaries: Record<string, string>;
  storageDir: string;
  homeDir: string;
  saveConfig: (updated: Partial<AppLevelConfig>) => void;
}

const homeDir = os.homedir();

// Tests must never read or write the user's real ~/.smith.
const storageDir = process.env.SMITH_STORAGE_DIR
  || ((process.env.VITEST || process.env.NODE_ENV === 'test')
    ? path.join(os.tmpdir(), `smith-test-storage-${process.pid}`)
    : path.join(homeDir, '.smith'));
fs.mkdirSync(storageDir, { recursive: true });

// A desktop app launched from Finder gets a minimal PATH, so the places agent CLIs are
// usually installed are added before anything is looked up.
const extraPathDirs = [
  path.join(homeDir, '.local', 'bin'),
  path.join(homeDir, '.claude', 'local'),
  path.join(homeDir, '.opencode', 'bin'),
  path.join(homeDir, '.bun', 'bin'),
  path.join(homeDir, '.npm-global', 'bin'),
  '/opt/homebrew/bin',
  '/usr/local/bin',
  // The desktop apps of OpenAI bring the Codex CLI along without putting it on PATH.
  ...['ChatGPT', 'Codex'].flatMap(app => ['/Applications', path.join(homeDir, 'Applications')].map(dir => path.join(dir, `${app}.app`, 'Contents', 'Resources', 'codex-cli', 'bin')))
];
{
  const current = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const missing = extraPathDirs.filter(dir => !current.includes(dir) && fs.existsSync(dir));
  if (missing.length > 0) process.env.PATH = [...current, ...missing].join(path.delimiter);
}

function detectDefaultBinaries(): Record<string, string> {
  const detected: Record<string, string> = {};
  for (const name of ['git', 'claude', 'codex', 'opencode']) {
    const found = findOnPath(name);
    if (found) detected[name] = found;
  }
  const cursor = findOnPath('cursor-agent');
  if (cursor) detected.cursor = cursor;
  return detected;
}

const detected = detectDefaultBinaries();
const configFile = path.join(storageDir, 'config.json');

function readConfigFile(): any {
  try {
    return JSON.parse(fs.readFileSync(configFile, 'utf-8')) || {};
  } catch {
    return {};
  }
}

const persistedConfig = readConfigFile();

/** Keeps exact http(s) origins. Anything else, such as a wildcard, is reported and left out. */
export function parseAllowedOrigins(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    console.warn('[smith] Ignoring app.allowedOrigins in config.json: it must be a list.');
    return [];
  }
  const origins = new Set<string>();
  for (const entry of value) {
    let url: URL | undefined;
    try {
      url = new URL(entry);
    } catch { /* reported below */ }
    const bare = url && /^https?:$/.test(url.protocol) && !url.hostname.includes('*')
      && url.href === `${url.origin}/`;
    if (bare) origins.add(url!.origin);
    else console.warn(`[smith] Ignoring allowed origin ${JSON.stringify(entry)}: write it as https://host or https://host:port.`);
  }
  return [...origins];
}

const HARNESS_KEYS = ['claude', 'codex', 'opencode', 'cursor'];

function pickBinaries(source: any): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of HARNESS_KEYS) {
    const value = source?.[key];
    if (typeof value === 'string' && value.trim()) out[key] = value.trim();
  }
  return out;
}

export const config: AppConfig = {
  port: Number(process.env.PORT) || persistedConfig.app?.port || 4100,
  host: process.env.HOST || '127.0.0.1',
  allowedOrigins: parseAllowedOrigins(persistedConfig.app?.allowedOrigins),
  gitPath: process.env.GIT_PATH || persistedConfig.app?.gitPath || detected.git || 'git',
  defaultRepoPath: persistedConfig.app?.defaultRepoPath || '',
  agentBinaries: {
    claude: detected.claude || 'claude',
    codex: detected.codex || 'codex',
    opencode: detected.opencode || 'opencode',
    cursor: detected.cursor || 'cursor-agent',
    ...pickBinaries(persistedConfig.agentBinaries)
  },
  detectedBinaries: detected,
  storageDir,
  homeDir,
  saveConfig: (updated: Partial<AppLevelConfig>) => {
    if (updated.agentBinaries) {
      config.agentBinaries = { ...config.agentBinaries, ...pickBinaries(updated.agentBinaries) };
    }
    if (updated.app) {
      if (updated.app.gitPath) config.gitPath = updated.app.gitPath;
      if (updated.app.defaultRepoPath !== undefined) config.defaultRepoPath = updated.app.defaultRepoPath;
      if (updated.app.port) config.port = updated.app.port;
    }

    try {
      // Allowed origins are set only in the file: the API has no login, so it must not be able
      // to let more websites in. Saving keeps what the file says, even if edited since the start.
      const { allowedOrigins } = readConfigFile().app || {};
      const saved = publicConfig();
      fs.writeFileSync(configFile, JSON.stringify({ ...saved, app: { ...saved.app, allowedOrigins } }, null, 2), 'utf-8');
    } catch (err) {
      console.error('Failed to persist config', err);
    }
  }
};

/** The configuration as returned by the API. The file also holds `app.allowedOrigins`. */
export function publicConfig(): AppLevelConfig {
  return {
    agentBinaries: config.agentBinaries,
    app: {
      gitPath: config.gitPath,
      defaultRepoPath: config.defaultRepoPath || '',
      port: config.port,
      theme: 'dark'
    },
    detectedBinaries: config.detectedBinaries
  };
}
