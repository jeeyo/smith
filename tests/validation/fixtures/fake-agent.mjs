/**
 * Stands in for an agent CLI at the process boundary. It is started by Smith's real adapters
 * with the real arguments, finds the board the way that CLI would, and talks to it over HTTP
 * with the official MCP client. Only the model is fake.
 *
 *   node fake-agent.mjs <harness> <...the arguments the adapter passed>
 *
 * FAKE_AGENT_LOG   file that receives one JSON line per run
 * FAKE_AGENT_MODE  work (default) | limit | hang
 */
import fs from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const [harness, ...args] = process.argv.slice(2);
const mode = process.env.FAKE_AGENT_MODE || 'work';
const after = flag => args[args.indexOf(flag) + 1];

// Smith asking which models there are, not a turn. Without an answer it has no list.
if (harness === 'claude' && args.includes('--input-format')) process.exit(0);

if (args.includes('--version')) {
  console.log('1.0.0');
  process.exit(0);
}

function boardFor() {
  if (harness === 'claude') {
    return JSON.parse(fs.readFileSync(after('--mcp-config'), 'utf-8')).mcpServers.board;
  }
  if (harness === 'opencode') return JSON.parse(process.env.OPENCODE_CONFIG_CONTENT).mcp.board;
  if (harness === 'cursor') {
    const text = fs.readFileSync(path.join(after('--plugin-dir'), '.mcp.json'), 'utf-8');
    return JSON.parse(text.replace(/\$\{env:(\w+)\}/g, (_, name) => process.env[name])).mcpServers.board;
  }
  const override = key => JSON.parse(args.find(a => a.startsWith(`mcp_servers.board.${key}=`)).split('=').slice(1).join('='));
  return { url: override('url'), headers: { Authorization: `Bearer ${process.env[override('bearer_token_env_var')]}` } };
}

function finish(text, isError = false) {
  if (harness === 'claude') {
    console.log(JSON.stringify({ type: 'result', is_error: isError, result: text, usage: { input_tokens: 10, output_tokens: 5 } }));
  } else if (harness === 'cursor') {
    console.log(JSON.stringify({ type: 'result', is_error: isError, result: text }));
  } else if (harness === 'opencode') {
    console.log(JSON.stringify(isError ? { type: 'error', error: { message: text } } : { type: 'text', part: { type: 'text', text } }));
  } else {
    console.log(JSON.stringify(isError ? { type: 'turn.failed', error: { message: text } } : { type: 'item.completed', item: { type: 'agent_message', text } }));
  }
  process.exit(isError ? 1 : 0);
}

const prompt = harness === 'claude' ? fs.readFileSync(0, 'utf-8') : args.at(-1);
fs.appendFileSync(process.env.FAKE_AGENT_LOG, JSON.stringify({ pid: process.pid, harness, args, cwd: process.cwd(), prompt }) + '\n');

if (mode === 'limit') finish("You've hit your usage limit · resets 3pm", true);

const board = boardFor();
const client = new Client({ name: `fake-${harness}`, version: '1.0.0' });
await client.connect(new StreamableHTTPClientTransport(new URL(board.url), { requestInit: { headers: board.headers } }));
const call = async (name, input = {}) => JSON.parse((await client.callTool({ name, arguments: input })).content[0].text);

const state = await call('board_read');
const held = state.yourCards[0];
const id = held || state.claimable[0];
if (!id) finish('Nothing to do.');
const taken = held ? await call('board_read', { cardId: held }) : await call('card_claim', { cardId: id });
if (!taken.card) finish(`Could not take ${id}: ${taken.message}`);

// The card is claimed and the CLI never comes back, as when the app is closed mid-turn.
if (mode === 'hang') await new Promise(() => setInterval(() => {}, 1000));

const { card } = taken;
if (card.kind === 'review') {
  await call('review_verdict', { cardId: id, pass: true, findings: 'Read the diff.' });
} else if (card.kind === 'verify') {
  await call('card_submit', { cardId: id, summary: 'npm test exit 0', passed: true });
} else {
  for (const file of card.fileScope) {
    const full = path.join(card.worktreePath, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, `// ${card.title}\n`);
  }
  await call('card_submit', { cardId: id, summary: `Wrote ${card.fileScope.join(', ')}` });
}
await client.close();
finish('Done.');
