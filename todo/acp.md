# Revisit ACP

Status: tried and put aside on 2026-12-24.

The [Agent Client Protocol](https://agentclientprotocol.com) (ACP) could replace the four adapters in `src/server/adapters` with one client. We built that client, ran Claude Code and Codex through it, and went back to one adapter per CLI. It worked, but was more to maintain:

- **It was not one contract.** Two of the four agents could not move, so Smith had ACP and the old way.
- **Claude Code and Codex need a translator**, `@agentclientprotocol/claude-agent-acp` and `codex-acp`. That is one more thing between Smith and the CLI that changes often.
- **ACP has no word for "the model does not answer, trying again".** Both translators tell it through a private extension in `_meta`. A turn that failed also ends with `end_turn`, and says so only there.
- **Shipping them** needs bundling, installs about 700 MB of CLI copies for developers, and puts Anthropic's Agent SDK, which is not open source, into the app.

## The agents

| Agent | Speaks ACP | What was in the way |
|---|---|---|
| Claude Code, Codex | Through a translator | The above |
| OpenCode | `opencode acp` | Says nothing while its model does not answer (seen with 2.5.1) |
| Cursor CLI | `cursor-agent acp` ([docs](https://cursor.com/docs/cli/acp)) | Reported to ignore the MCP servers of `session/new` |

Cursor is not tested: it needs a machine with `cursor-agent`. Users report the problem [here](https://forum.cursor.com/t/acp-agent-silently-ignores-mcpservers-in-session-new/153623) and [here](https://forum.cursor.com/t/mcp-servers-passed-via-session-new-dont-work-in-acp-mode/153823); we saw no confirmation of a fix. The board is such a server, so a Cursor worker could not reach it.

## When to look again

When all of these are true, or when several more agents are to be added:

1. Cursor passes on the MCP servers of `session/new`.
2. ACP itself says that a model does not answer, and that a turn failed, and the agents use it.
3. Claude Code speaks ACP itself, or its translator can be shipped freely.

## What to test with Cursor

With `cursor-agent` installed and signed in, send `initialize`, `session/new` with one HTTP MCP server, and a prompt that asks for one of its tools.

1. Does the server get a request? If not, does `--plugin-dir` or `--approve-mcps` help?
2. Does it need `authenticate` (`cursor_login`) although the user is signed in?
3. Does `session/new` return `configOptions` for the model and the mode, and which mode works without asking?
4. Does it say when the model does not answer, and when a turn failed?
5. Does stopping the process also stop what it started?
