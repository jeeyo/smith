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
export function taggedPeers(text: string, peerIds: string[]): string[] {
  // Written to a name nobody has: the workers it goes on to mention are not the ones meant.
  if (unknownTag(text, peerIds)) return [];
  const lines = text.trim().split('\n');
  const names = openingTags(lines[0]).length > 0 ? lines.flatMap(openingTags) : Array.from(text.matchAll(TAG), m => m[1]);
  const found = new Set<string>();
  for (const name of names) {
    const id = peerIds.find(p => p.toLowerCase() === name.toLowerCase());
    if (id) found.add(id);
  }
  return Array.from(found);
}

/** A name the message opens by tagging that no worker has, most likely a typing mistake. */
export function unknownTag(text: string, peerIds: string[]): string | undefined {
  // "@scope/package" is a package name, not a person.
  const name = text.match(/^\s*@([a-z0-9][\w-]*(?:\.[\w-]+)*)(?![\w/-])/i)?.[1];
  return name && !peerIds.some(p => p.toLowerCase() === name.toLowerCase()) ? name : undefined;
}
