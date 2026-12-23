import { Router } from 'express';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { callSmithTool, smithToolsFor, SMITH_INSTRUCTIONS, type SmithRole } from './smith-tools.ts';
import { VERSION } from './version.ts';

/**
 * No auth and no MCP session state; each POST owns its own transport. `role=worker` narrows
 * the tools board workers are offered; it is not a security boundary.
 */
export const smithMcpRouter = Router();

/** There is no MCP session to remember the client's name in; its HTTP header tells it as well. */
function callerName(userAgent = ''): string {
  const known: Array<[RegExp, string]> = [[/claude/i, 'Claude Code'], [/codex/i, 'Codex'], [/opencode/i, 'OpenCode'], [/cursor/i, 'Cursor']];
  return known.find(([pattern]) => pattern.test(userAgent))?.[1] || 'Another agent';
}

smithMcpRouter.post('/', async (req, res) => {
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  const role: SmithRole = req.query.role === 'worker' ? 'worker' : 'user';
  const server = new Server({ name: 'smith', version: VERSION }, { capabilities: { tools: {} }, instructions: role === 'user' ? SMITH_INSTRUCTIONS : undefined });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: smithToolsFor(role) }));
  server.setRequestHandler(CallToolRequestSchema, async request => {
    try {
      const value = await callSmithTool(request.params.name, request.params.arguments, {
        sessionId: typeof req.query.sessionId === 'string' ? req.query.sessionId : undefined,
        caller: callerName(req.headers['user-agent'])
      }, role);
      return { content: [{ type: 'text', text: JSON.stringify(value) }] };
    } catch (err: any) { return { isError: true, content: [{ type: 'text', text: err.message }] }; }
  });
  res.on('close', () => { void server.close().catch(() => {}); });
  try { await server.connect(transport); await transport.handleRequest(req, res, req.body); }
  catch { if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', id: req.body?.id ?? null, error: { code: -32603, message: 'MCP request failed' } }); }
});
smithMcpRouter.all('/', (_req, res) => res.set('Allow', 'POST').status(405).end());
