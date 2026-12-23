import type { CliOff, CliTools, TeamPreset } from './types.ts';
import type { HarnessId } from './board.ts';

type Tools = TeamPreset['tools'];

/**
 * What to switch off so that only `picks` stay on. A team keeps what it uses and a session what
 * it goes without, so a team brings nothing along by surprise in a repository it has not seen.
 * CLIs already in `off` are left as they are.
 */
export function offExcept(picks: Tools, clis: CliTools[], off: CliOff = {}): CliOff {
  const next = { ...off };
  for (const cli of clis) {
    if (!cli.selectable || next[cli.agentId]) continue;
    const keep = picks[cli.agentId];
    next[cli.agentId] = {
      mcpServers: cli.mcpServers.map(t => t.id).filter(id => !keep?.mcpServers.includes(id)),
      skills: cli.skills.map(t => t.id).filter(id => !keep?.skills.includes(id))
    };
  }
  return next;
}

/** The other way round. Picks of `before` that are not on this machine or repository are kept. */
export function picksFrom(off: CliOff, clis: CliTools[], harnesses: HarnessId[], before: Tools = {}): Tools {
  const picks: Tools = {};
  for (const harness of new Set(harnesses)) {
    const cli = clis.find(c => c.agentId === harness && c.selectable);
    const names = (kind: 'mcpServers' | 'skills') => {
      const known = cli?.[kind].map(t => t.id) || [];
      const missing = (before[harness]?.[kind] || []).filter(id => !known.includes(id));
      return [...known.filter(id => !off[harness]?.[kind].includes(id)), ...missing].sort();
    };
    picks[harness] = { mcpServers: names('mcpServers'), skills: names('skills') };
  }
  return picks;
}

/** Picks of a team that the CLIs do not have in this repository. */
export function missingPicks(picks: Tools, clis: CliTools[]): string[] {
  const missing = new Set<string>();
  for (const cli of clis) {
    if (!cli.selectable) continue;
    for (const kind of ['mcpServers', 'skills'] as const) {
      for (const id of picks[cli.agentId]?.[kind] || []) if (!cli[kind].some(t => t.id === id)) missing.add(id);
    }
  }
  return Array.from(missing);
}
