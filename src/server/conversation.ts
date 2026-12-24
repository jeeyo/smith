import { BoardError } from './board.ts';
import { sessionChat } from './session-chat.ts';
import { GoalChatMessage } from '../shared/types.ts';

/**
 * The session's chat as its workers see it: the recent part in their prompt, the rest through the
 * conversation tools (docs/designs/peer-board.md, section 7). Messages are only ever added, so
 * their position, counted from 1, serves as a short id.
 */

/** Messages conversation_tail returns unless asked for another number, and the most it returns. */
const TAIL_MESSAGES = 10;
const MAX_TAIL_MESSAGES = 20;
const TAIL_CHARS = 2000;
const MAX_MATCHES = 10;
const MATCH_CHARS = 300;
const NEIGHBOUR_CHARS = 150;
const READ_CHARS = 20_000;

interface Numbered {
  id: number;
  message: GoalChatMessage;
}

export interface Room {
  messages: number;
  chars: number;
  /** One message may not take more, so a long file does not push out everything said before it. */
  messageChars: number;
}

const numbered = (sessionId: string): Numbered[] => sessionChat.history(sessionId).map((message, i) => ({ id: i + 1, message }));

const speaker = (m: GoalChatMessage) => (m.sender === 'user' ? 'User' : m.sender === 'agent' ? `@${m.peer}` : 'Board');

/** The messages this one answers. They need not be next to it when several workers talk. */
function answered(all: Numbered[], m: GoalChatMessage): number[] {
  return m.replyTo?.length ? all.filter(o => m.replyTo!.includes(o.message.id)).map(o => o.id) : [];
}

/** The newest messages that fit, oldest first. Whatever is left out is named, with the way to get it. */
export function recentConversation(sessionId: string, room: Room, wanted: (m: GoalChatMessage) => boolean = () => true): string {
  const all = numbered(sessionId);
  const messages = all.filter(({ message }) => wanted(message));
  const carried: string[] = [];
  let left = room.chars;
  let oldest = 0;
  for (const { id, message } of messages.slice(-room.messages).reverse()) {
    if (left <= 0) break;
    const { content } = message;
    const most = Math.min(left, room.messageChars);
    const answers = answered(all, message);
    const about = [String(id), message.to?.length ? `to ${message.to.map(p => `@${p}`).join(', ')}` : '', answers.length ? `answers ${answers.join(', ')}` : ''];
    const rest = content.length > most ? `\n[cut here: conversation_read with id ${id} has all ${content.length} characters]` : '';
    carried.unshift(`[${about.filter(Boolean).join(', ')}] ${speaker(message)}: ${content.slice(0, most)}${rest}`);
    left -= Math.min(content.length, most);
    oldest = id;
  }
  if (carried.length < messages.length) carried.unshift(`[older messages are left out: conversation_tail with before ${oldest} has them]`);
  return carried.join('\n\n');
}

/** One message for a tool's answer, cut to `most` characters from `start`. A cut one states its full length. */
function view(all: Numbered[], { id, message }: Numbered, most: number, start = 0) {
  const { content } = message;
  const end = Math.min(content.length, start + most);
  const answers = answered(all, message);
  return {
    id,
    from: speaker(message),
    to: message.to?.length ? message.to.map(p => `@${p}`) : undefined,
    answers: answers.length > 0 ? answers : undefined,
    at: new Date(message.timestamp).toISOString(),
    text: `${start > 0 ? '…' : ''}${content.slice(start, end)}${end < content.length ? '…' : ''}`,
    fullLength: start > 0 || end < content.length ? content.length : undefined
  };
}

function wholeNumber(value: unknown, name: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new BoardError('invalid', `${name} must be a whole number.`);
  return n;
}

const older = (all: Numbered[], before: unknown) => {
  const limit = wholeNumber(before, 'before');
  return limit === undefined ? all : all.filter(m => m.id < limit);
};

export function conversationTail(sessionId: string, args: { before?: unknown; count?: unknown }) {
  const all = numbered(sessionId);
  const range = older(all, args.before);
  const count = Math.min(MAX_TAIL_MESSAGES, Math.max(1, wholeNumber(args.count, 'count') ?? TAIL_MESSAGES));
  const shown = range.slice(-count);
  return { messages: shown.map(m => view(all, m, TAIL_CHARS)), olderMessages: range.length - shown.length };
}

/** Plain text rather than a regular expression: a careless one could hold up the whole server. */
export function conversationGrep(sessionId: string, args: { pattern?: unknown; before?: unknown }) {
  const terms = String(args.pattern ?? '').toLowerCase().split('|').map(t => t.trim()).filter(Boolean);
  if (terms.length === 0) throw new BoardError('invalid', 'pattern is empty. Pass the text to look for.');
  const all = numbered(sessionId);
  const find = (text: string) => Math.min(...terms.map(t => text.toLowerCase().indexOf(t)).filter(at => at >= 0));
  const matches = older(all, args.before).filter(m => Number.isFinite(find(m.message.content)));
  const shown = new Set(matches.slice(-MAX_MATCHES).map(m => m.id));

  // A short message says little without the ones around it, or the one it answers.
  const context = new Set<number>();
  for (const id of shown) {
    for (const near of [id - 1, id + 1, ...answered(all, all[id - 1].message)]) context.add(near);
  }
  return {
    messages: all
      .filter(m => shown.has(m.id) || context.has(m.id))
      .map(m => {
        if (!shown.has(m.id)) return view(all, m, NEIGHBOUR_CHARS);
        const start = Math.max(0, find(m.message.content) - MATCH_CHARS / 3);
        return { match: true, ...view(all, m, MATCH_CHARS, m.message.content.length <= MATCH_CHARS ? 0 : start) };
      }),
    matches: shown.size,
    olderMatches: matches.length - shown.size
  };
}

export function conversationRead(sessionId: string, args: { id?: unknown; start?: unknown }) {
  const all = numbered(sessionId);
  const id = wholeNumber(args.id, 'id');
  const found = all.find(m => m.id === id);
  if (!found) throw new BoardError('not_found', `There is no message ${args.id}. The conversation has ${all.length}, numbered from 1.`);
  const start = wholeNumber(args.start, 'start') ?? 0;
  const next = start + READ_CHARS;
  return {
    message: view(all, found, READ_CHARS, start),
    continueAt: next < found.message.content.length ? next : undefined,
    around: all.filter(m => Math.abs(m.id - found.id) === 1).map(m => view(all, m, NEIGHBOUR_CHARS))
  };
}
