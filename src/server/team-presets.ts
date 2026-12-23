import fs from 'node:fs';
import path from 'node:path';
import { v4 as uuidv4 } from 'uuid';
import type { SessionCreateInput, TeamPreset } from '../shared/types.ts';
import type { ReviewMode, Tier } from '../shared/board.ts';
import { offExcept } from '../shared/team-presets.ts';
import { isHarness } from './adapters/index.ts';
import { listCliTools, parseCliOff } from './cli-tools.ts';
import { config } from './config.ts';

/** Named teams to start a session with, saved in ~/.smith/teams.json. */

const file = path.join(config.storageDir, 'teams.json');
const MAX_WORKERS = 24;

export class TeamPresetError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

function load(): TeamPreset[] {
  if (!fs.existsSync(file)) return [];
  try {
    const teams = JSON.parse(fs.readFileSync(file, 'utf-8'));
    if (Array.isArray(teams)) return teams;
  } catch {}
  // Kept, so that the next save does not write over teams that could still be rescued.
  fs.renameSync(file, `${file}.unreadable`);
  console.warn(`Could not read ${file}; it was renamed to teams.json.unreadable.`);
  return [];
}

let teams = load();

function save(next: TeamPreset[]) {
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(next, null, 2), { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
  teams = next;
}

function parse(input: any, id?: string): Omit<TeamPreset, 'id'> {
  const name = typeof input?.name === 'string' ? input.name.trim() : '';
  if (!name || name.length > 60) throw new TeamPresetError('Give the team a name of at most 60 characters.');
  if (teams.some(t => t.id !== id && t.name.toLowerCase() === name.toLowerCase())) throw new TeamPresetError(`There is already a team named "${name}".`, 409);
  if (!Array.isArray(input.agents) || input.agents.length === 0 || input.agents.length > MAX_WORKERS) throw new TeamPresetError(`A team needs 1 to ${MAX_WORKERS} workers.`);
  const agents = input.agents.map((a: any) => {
    if (!isHarness(a?.agentId) || typeof a.model !== 'string' || !a.model.trim() || ![1, 2, 3].includes(a.tier)) throw new TeamPresetError('Each worker needs a CLI, a model and a tier from 1 to 3.');
    return { agentId: a.agentId, model: a.model.trim(), tier: a.tier as Tier };
  });
  const reviewMode = (input.reviewMode ?? 'normal') as ReviewMode;
  if (!['fast', 'normal', 'thorough'].includes(reviewMode)) throw new TeamPresetError('reviewMode must be fast, normal or thorough.');
  try {
    return { name, agents, reviewMode, tools: parseCliOff(input.tools, 'tools') || {} };
  } catch (err: any) {
    throw new TeamPresetError(err.message);
  }
}

function at(id: string): TeamPreset {
  const team = teams.find(t => t.id === id);
  if (!team) throw new TeamPresetError('Team not found.', 404);
  return team;
}

export const teamPresets = {
  list: () => [...teams].sort((a, b) => a.name.localeCompare(b.name)),
  create(input: unknown): TeamPreset {
    const team = { id: uuidv4(), ...parse(input) };
    save([...teams, team]);
    return team;
  },
  /** Replaces the fields that are given. */
  update(id: string, input: any): TeamPreset {
    const team = { id, ...parse({ ...at(id), ...input }, id) };
    save(teams.map(t => (t.id === id ? team : t)));
    return team;
  },
  remove(id: string) {
    at(id);
    save(teams.filter(t => t.id !== id));
  }
};

/** Fills in what a request to create a session leaves to the team it names. */
export async function withTeam(input: SessionCreateInput, repoPath: string): Promise<SessionCreateInput> {
  if (!input.team) return input;
  const wanted = String(input.team).trim();
  const team = teams.find(t => t.id === wanted) || teams.find(t => t.name.toLowerCase() === wanted.toLowerCase());
  if (!team) throw new Error(`There is no team named "${wanted}".`);
  const agents = input.agents?.length ? input.agents : team.agents;
  return {
    ...input,
    agents,
    reviewMode: input.reviewMode || team.reviewMode,
    off: input.off || offExcept(team.tools, await listCliTools(Array.from(new Set(agents.map(a => a.agentId))).filter(isHarness), repoPath))
  };
}
