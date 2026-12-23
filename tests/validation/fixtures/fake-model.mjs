/**
 * A model provider with a script instead of a model, for the real CLIs. It speaks the three APIs
 * they use, so a whole turn runs through the real adapter and the real CLI without any usage.
 *
 *   work    call the board's board_read, then answer "All done."
 *   refuse  fail every request
 */
import http from 'node:http';

export async function startFakeModel(mode = 'work') {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    let body = {};
    try { body = JSON.parse(raw); } catch {}
    if (req.method !== 'POST' || !body.stream) {
      res.writeHead(req.method === 'POST' ? 400 : 200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(req.method === 'POST' ? { error: { type: 'invalid_request_error', message: 'only streams' } } : { data: [], models: [] }));
    }
    requests.push({ url: req.url, body });
    if (mode === 'refuse') {
      res.writeHead(529, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'The model is overloaded.' } }));
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const send = (data, event) => res.write(`${event ? `event: ${event}\n` : ''}data: ${JSON.stringify(data)}\n\n`);
    const text = JSON.stringify(body.messages || body.input || '');
    // Claude Code offers the tools of MCP servers only once the model has searched for them.
    const search = (body.tools || []).find(t => t.name === 'ToolSearch');
    const steps = (text.match(/"type":"tool_result"|"role":"tool"|"type":"function_call_output"/g) || []).length;
    const names = (body.tools || []).flatMap(t => t.type === 'namespace' ? t.tools.map(x => ({ name: x.name, namespace: t.name })) : [{ name: t.function?.name || t.name }]);
    const read = names.find(t => /board_read$/.test(t.name || ''));
    const tool = steps === 0 && !read && search ? { name: 'ToolSearch', input: { query: 'select:mcp__board__board_read', max_results: 1 } }
      : steps < (search ? 2 : 1) ? read || (search && { name: 'mcp__board__board_read' }) : undefined;
    if (req.url.includes('/messages')) anthropic(send, body, tool);
    else if (req.url.includes('/responses')) responses(send, tool);
    else completions(send, res, tool);
    res.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, requests, close: () => { server.closeAllConnections(); server.close(); } };
}

const ANSWER = 'All done.';

function anthropic(send, body, tool) {
  const say = data => send(data, data.type);
  say({ type: 'message_start', message: { id: `msg_${Date.now()}`, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } });
  say({ type: 'content_block_start', index: 0, content_block: tool ? { type: 'tool_use', id: `toolu_${Date.now()}`, name: tool.name, input: {} } : { type: 'text', text: '' } });
  say({ type: 'content_block_delta', index: 0, delta: tool ? { type: 'input_json_delta', partial_json: JSON.stringify(tool.input || {}) } : { type: 'text_delta', text: ANSWER } });
  say({ type: 'content_block_stop', index: 0 });
  say({ type: 'message_delta', delta: { stop_reason: tool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } });
  say({ type: 'message_stop' });
}

function responses(send, tool) {
  const say = data => send(data, data.type);
  const item = tool
    ? { type: 'function_call', id: 'fc_1', call_id: 'call_1', ...tool, arguments: '{}', status: 'completed' }
    : { type: 'message', id: 'msg_1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: ANSWER, annotations: [] }] };
  say({ type: 'response.created', response: { id: 'resp_1', status: 'in_progress', output: [] } });
  say({ type: 'response.output_item.added', output_index: 0, item: tool ? { ...item, arguments: '' } : { ...item, content: [] } });
  if (!tool) say({ type: 'response.output_text.delta', item_id: 'msg_1', output_index: 0, content_index: 0, delta: ANSWER });
  say({ type: 'response.output_item.done', output_index: 0, item });
  say({ type: 'response.completed', response: { id: 'resp_1', status: 'completed', output: [item], usage: { input_tokens: 10, input_tokens_details: { cached_tokens: 0 }, output_tokens: 5, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 15 } } });
}

function completions(send, res, tool) {
  const chunk = (delta, finish_reason = null) => send({ id: 'c1', object: 'chat.completion.chunk', created: 1, model: 'fake', choices: [{ index: 0, delta, finish_reason }] });
  chunk(tool ? { role: 'assistant', tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: tool.name, arguments: '{}' } }] } : { role: 'assistant', content: ANSWER });
  chunk({}, tool ? 'tool_calls' : 'stop');
  send({ id: 'c1', object: 'chat.completion.chunk', created: 1, model: 'fake', choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } });
  res.write('data: [DONE]\n\n');
}
