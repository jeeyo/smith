import { PeerId, Tier } from './board.ts';

/** What a tag needs to know of a worker. */
export interface Taggable {
  id: PeerId;
  tier: Tier;
}

/** Tags that stand for several workers. Only capitals are read as one: workers' names have none. */
const GROUPS: Record<string, (worker: Taggable) => boolean> = {
  ALL: () => true,
  TIER3: w => w.tier === 3,
  TIER2: w => w.tier === 2,
  TIER1: w => w.tier === 1
};

export const isGroupTag = (name: string) => Object.hasOwn(GROUPS, name);

/** The group tags that reach somebody in this team, with whom. */
export function groupTags(team: Taggable[]): Array<{ tag: string; ids: PeerId[] }> {
  return Object.keys(GROUPS).map(tag => ({ tag, ids: tagged(tag, team) })).filter(g => g.ids.length > 0);
}

/** The workers one tag stands for; none if it is no worker's name and no group with anybody in it. */
function tagged(name: string, team: Taggable[]): PeerId[] {
  if (isGroupTag(name)) return team.filter(GROUPS[name]).map(w => w.id);
  return team.filter(w => w.id.toLowerCase() === name.toLowerCase()).map(w => w.id);
}

const TAG = /(?:^|[^\w@./:-])@([a-z0-9][\w-]*(?:\.[\w-]+)*)/gi;

/** The next name in a row of tags such as "@a, @b and @c". A colon ends the row. */
const NEXT = /^[\s,;&+]*(?:and\s+)?@([a-z0-9][\w-]*(?:\.[\w-]+)*)(?![\w/-])/i;

/** The names a line opens by tagging. */
function openingTags(line: string): string[] {
  const names: string[] = [];
  for (let match = line.match(NEXT); match; match = line.match(NEXT)) {
    names.push(match[1]);
    line = line.slice(match[0].length);
  }
  return names;
}

/**
 * The workers a chat message is written to, in the order they are named. If it opens with tags,
 * those are the ones, with any that open a later line; a tag further on only speaks about a
 * worker. If it does not, everyone it tags is meant.
 */
export function taggedPeers(text: string, team: Taggable[]): PeerId[] {
  // Written to a name nobody has: the workers it goes on to mention are not the ones meant.
  if (unknownTag(text, team)) return [];
  const lines = text.trim().split('\n');
  const names = openingTags(lines[0]).length > 0 ? lines.flatMap(openingTags) : Array.from(text.matchAll(TAG), m => m[1]);
  return Array.from(new Set(names.flatMap(name => tagged(name, team))));
}

/** A tag the message opens with that reaches nobody: most likely a typing mistake, or a tier without workers. */
export function unknownTag(text: string, team: Taggable[]): string | undefined {
  // "@scope/package" is a package name, not a person.
  const name = text.match(/^\s*@([a-z0-9][\w-]*(?:\.[\w-]+)*)(?![\w/-])/i)?.[1];
  return name && tagged(name, team).length === 0 ? name : undefined;
}
