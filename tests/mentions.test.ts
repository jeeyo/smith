import { describe, expect, it } from 'vitest';
import { groupTags, Taggable, taggedPeers, unknownTag } from '../src/shared/mentions.ts';

const team: Taggable[] = [{ id: 'claude-1', tier: 3 }, { id: 'claude-10', tier: 3 }, { id: 'opencode-1', tier: 1 }];

describe('Tags in a chat message', () => {
  it.each([
    ['@claude-1 hi', ['claude-1']],
    ['@claude-10: hi', ['claude-10']],
    ['hey @OpenCode-1, and (@claude-1)?', ['opencode-1', 'claude-1']],
    ["is @claude-1's card done.", ['claude-1']],
    ['ask @claude-1.', ['claude-1']],
    ['mail me@claude-1', []],
    ['@claude hi', []],
    // Written to the workers it opens with; the others are only spoken about.
    ["@claude-1 check what's @opencode-1 just proposed", ['claude-1']],
    ['@claude-1: @opencode-1 is wrong', ['claude-1']],
    ['@claude-1 @opencode-1 compare with @claude-10', ['claude-1', 'opencode-1']],
    ['@claude-1, @opencode-1 and @claude-10: status?', ['claude-1', 'opencode-1', 'claude-10']],
    ['@claude-1 do a\n@opencode-1 do b, not like @claude-10', ['claude-1', 'opencode-1']],
    ["hey @claude-1, is @opencode-1's plan valid?", ['claude-1', 'opencode-1']],
    ['@cluade-1 check what @opencode-1 proposed', []],
    ['@types/node is old, @claude-1', ['claude-1']],
    // Groups, in capitals only.
    ['@ALL status?', ['claude-1', 'claude-10', 'opencode-1']],
    ['@TIER3 review this', ['claude-1', 'claude-10']],
    ['@TIER1, @claude-1: hi', ['opencode-1', 'claude-1']],
    ['@ALL @claude-1 hi', ['claude-1', 'claude-10', 'opencode-1']],
    ["@claude-1 is @ALL's work merged?", ['claude-1']],
    ['hey @TIER1', ['opencode-1']],
    ['@TIER2 hi', []],
    ['@all hi', []],
    ['@ALLOW hi', []]
  ])('%s', (text, expected) => expect(taggedPeers(text, team)).toEqual(expected));

  it.each([
    ['@cluade-1 hi', 'cluade-1'],
    ['@claude-1 hi', undefined],
    ['@types/node is out of date', undefined],
    ['update @types', undefined],
    ['@ALL hi', undefined],
    ['@TIER2 hi', 'TIER2'],
    ['@all hi', 'all']
  ])('unknown: %s', (text, expected) => expect(unknownTag(text, team)).toBe(expected));

  it('offers only the groups that reach somebody', () => {
    expect(groupTags(team).map(g => g.tag)).toEqual(['ALL', 'TIER3', 'TIER1']);
  });

  it('does not take a worker called all for the group', () => {
    const named: Taggable[] = [...team, { id: 'all', tier: 2 }];
    expect(taggedPeers('@all hi', named)).toEqual(['all']);
    expect(taggedPeers('@ALL hi', named)).toHaveLength(4);
  });
});
