const TAG = /(?:^|[^\w@./:-])@([a-z0-9][\w-]*(?:\.[\w-]+)*)/gi;

/** The workers tagged as @id anywhere in a chat message, in the order they are named. */
export function taggedPeers(text: string, peerIds: string[]): string[] {
  const found = new Set<string>();
  for (const [, name] of text.matchAll(TAG)) {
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
