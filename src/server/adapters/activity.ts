import path from 'node:path';

/** What a CLI's output says its agent is doing, in a few words for the user. */

const MAX_CHARS = 140;

/** The first line with something in it, shortened. */
export function brief(text: string): string {
  const line = text.split('\n').map(l => l.trim()).find(Boolean) || '';
  return line.length > MAX_CHARS ? `${line.slice(0, MAX_CHARS - 1)}…` : line;
}

const BOARD_TOOLS: Record<string, string> = {
  board_read: 'Read the board',
  conversation_tail: 'Read the conversation',
  conversation_grep: 'Search the conversation',
  conversation_read: 'Read the conversation',
  plan_write: 'Write the plan',
  card_claim: 'Claim',
  card_submit: 'Hand in',
  card_note: 'Write a note on',
  card_release: 'Give back',
  card_create: 'Create a card',
  review_verdict: 'Judge',
  ask_user: 'Ask you about'
};

/**
 * One tool call. The CLIs name their tools and arguments differently, and prefix those of MCP
 * servers, so this goes by what the arguments hold.
 */
export function describeTool(tool: string, input: any, cwd: string): string {
  const name = tool.replace(/^mcp__.+?__/, '');
  const args = input && typeof input === 'object' ? input : {};
  const board = Object.keys(BOARD_TOOLS).find(k => name === k || name.endsWith(`_${k}`));
  if (board) return brief(`${BOARD_TOOLS[board]} ${args.cardId || ''}`);
  if (typeof args.command === 'string') return brief(`Run ${args.command.trim()}`);
  const file = args.file_path ?? args.filePath ?? args.path;
  const search = args.pattern ?? args.query;
  if (typeof search === 'string') return brief(`Search for ${search}`);
  if (typeof file === 'string') {
    const inside = path.relative(cwd, path.resolve(cwd, file));
    return brief(`${/write|edit|patch|delete/i.test(name) ? 'Edit' : 'Read'} ${inside.startsWith('..') ? file : inside || 'the folder'}`);
  }
  if (typeof args.url === 'string') return brief(`Open ${args.url}`);
  return brief(`Use ${name}`);
}

/** Reads a CLI's stdout as one JSON event per line. `handle` returns false to let go of the line. */
export function onEvents(handle: (event: any) => void | false) {
  return (line: string, stream: 'stdout' | 'stderr'): void | false => {
    if (stream !== 'stdout') return;
    let event: any;
    try { event = JSON.parse(line); } catch { return; }
    if (typeof event?.type === 'string') return handle(event);
  };
}

export const retrying = (error: unknown, attempt?: number) =>
  brief(`The model does not answer: ${error || 'no reason given'}`) + (attempt ? ` (attempt ${attempt})` : '');
