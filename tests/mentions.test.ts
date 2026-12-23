import { describe, expect, it } from 'vitest';
import { taggedPeers, unknownTag } from '../src/shared/mentions.ts';

const team = ['claude-1', 'claude-10', 'opencode-1'];

describe('Tags in a chat message', () => {
  it.each([
    ['@claude-1 hi', ['claude-1']],
    ['@claude-10: hi', ['claude-10']],
    ['hey @OpenCode-1, and (@claude-1)?', ['opencode-1', 'claude-1']],
    ["is @claude-1's card done.", ['claude-1']],
    ['ask @claude-1.', ['claude-1']],
    ['mail me@claude-1', []],
    ['@claude hi', []]
  ])('%s', (text, expected) => expect(taggedPeers(text, team)).toEqual(expected));

  it.each([
    ['@cluade-1 hi', 'cluade-1'],
    ['@claude-1 hi', undefined],
    ['@types/node is out of date', undefined],
    ['update @types', undefined]
  ])('unknown: %s', (text, expected) => expect(unknownTag(text, team)).toBe(expected));
});
