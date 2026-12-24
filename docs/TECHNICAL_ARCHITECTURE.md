# Smith architecture

Smith is a local server with a React UI, wrapped in a Tauri 2 shell. This document says where things are and what is not obvious from the code. The reasoning behind the board is in [designs/peer-board.md](designs/peer-board.md).

```mermaid
flowchart TB
    subgraph Client ["src/client (React 19, Vite, Tailwind)"]
        App["App.tsx: state, REST, WebSocket"]
        Views["components/*: chat, board, files, terminals"]
    end
    subgraph Server ["src/server (Express, ws)"]
        Routes["routes/*, tasks.ts: REST"]
        Smith["smith-mcp.ts: /mcp, for other agents"]
        MCP["mcp-server.ts: /mcp/board, for workers"]
        Tools["board-tools.ts: tools and their Git work"]
        Board["board.ts: cards and rules, no I/O"]
        Sched["scheduler.ts: wakes workers, runs turns"]
        Team["team.ts: user input to goals, cards, answers"]
        Git["worktree-manager.ts"]
        Adapters["adapters/*: one turn per CLI"]
    end
    Views --> App <--> Routes
    Smith --> Routes
    Routes --> Team --> Board
    Sched --> Adapters
    Sched --> Board
    Adapters -->|CLI connects back| MCP --> Tools --> Board
    Tools --> Git
```

## Life of a goal

1. `team.ts` turns the user's message into a goal and seeds the board: from the spec's task list, or with one card asking for a plan.
2. `scheduler.ts` runs `tick` on every board change, turn end and 30 seconds. For each idle worker it asks the board for a reason to wake, and starts a turn if there is one.
3. The adapter runs the CLI once. The CLI connects back to `/mcp/board` with a token that is valid for that turn and that worker.
4. `board-tools.ts` applies each tool call. Claiming creates the card's branch and worktree. Submitting commits, checks the diff against the file scope, and leads to a review or a merge.
5. When all cards are finished, a verify card runs the project's commands. `team.ts` announces the result in the chat.

In Goal mode there is no verify card. When no card is open the scheduler has `checks.ts` run the user's checks in a scratch checkout of the session branch, and the board completes the goal, opens the next round with a plan card, or pauses.

In plan mode (`brainstorm.ts`) no goal runs: planners take turns on a shared draft, and `approvePlan` passes it to `startGoal`.

## Storage

Everything is under `~/.smith`, or `SMITH_STORAGE_DIR`. Tests use a temporary folder.

| Path | Content |
|---|---|
| `sessions/<id>.json` | Repository, worktree, workers, review mode, customizations |
| `boards/<id>.json`, `<id>.log.jsonl` | The board, and its append-only change log |
| `chats/<id>.json`, `specs/<id>.md` | Conversation, and the spec of a goal typed in the chat |
| `turns/` | Finished turns, for the files panel |
| `teams.json` | Saved teams |
| `catalog.json`, `skills/` | Skills and MCP servers added in Smith |
| `mcp-oauth.json` | OAuth registrations and tokens |
| `config.json` | App settings |

## Agent CLIs (`adapters/*`)

| CLI | How a turn runs and gets the board | Run with the real CLI |
|---|---|---|
| Claude Code | `claude -p --output-format stream-json --mcp-config <file>` | The live tests, 2.1.352 with Sonnet |
| Codex | `codex exec --json` with `-c mcp_servers.*` overrides | Whole turns with a scripted model, 0.179; a full goal before `--json` |
| OpenCode | `opencode run --format json`, config in `OPENCODE_CONFIG_CONTENT` | The live tests, v2.5.1 with a local model |
| Cursor CLI | `cursor-agent -p --force --plugin-dir <dir>` with a per-turn plugin | Board tool calls, CLI 2026.11.22; not rerun for v0.5.0 |

- One client for all of them over ACP was tried and put aside; `todo/acp.md` says why and when to look again.
- `probeHealth` only asks for the version, so it spends no usage.
- `model-discovery.ts` asks each CLI for its models at startup and on **Re-check**, without a prompt. Smith names no model itself: if a CLI does not answer, the user types one.
- A failed turn carries the last lines the CLI printed (`lastWords` in `adapters/shared.ts`), for the user to read. The scheduler does not interpret them; see section 7.1 of `designs/peer-board.md`.
- What a CLI prints becomes `turn:activity` events (`adapters/activity.ts`). The client decides from their age whether a turn looks stuck, and the scheduler ends a turn that stays silent. Adapters set no time limit.
- Costs are what the CLI reports (`cost-engine.ts`). Smith keeps no price list.

## Skills and MCP servers

There are two sources:

- **The user's CLIs** (`cli-tools.ts`). Smith asks each CLI what it has configured; for Cursor it reads the config files. A session stores what is *off*, so a client that never chose keeps everything. Adapters apply that for one run and never write to the user's configuration. A saved team stores what is *picked* instead, and `offExcept` converts it.
- **Added in Smith** (`catalog.ts`). `resolveFor` works out what one worker gets on one turn.

Codex refuses to start on an incomplete server entry, so its adapter asks `codex mcp list` for each server's kind and overrides it with a whole, disabled entry.

Workers reach remote servers through a proxy in Smith (`mcp-connections.ts`), which adds and refreshes OAuth tokens. The CLIs never see the tokens.

## Git (`worktree-manager.ts`)

- Card branches are named `<session branch>--<card id>`. For a session on an existing branch (`worktree.startCommit` is set) the first part is `smith/<worktree folder>` instead; see `workPrefix`.
- Commands that change something run only in a directory that is the root of its own worktree. If a session has no real worktree, cards are worked in its plain folder, without scope checks and merges.
- A turn's changes are kept as tree objects (`turn-changes.ts`), so they can be read after the card's worktree is gone. Nothing references them, so `git gc` removes them in time.
- Whether a session is merged or pushed is not stored. `branchState` asks Git each time, without contacting the remote, so it is right after a squash merge or work in a terminal too.

## Tasks from other agents (`smith-mcp.ts`, `smith-tools.ts`, `tasks.ts`)

`/mcp` is stateless Streamable HTTP without authentication. Its tools call the same REST services as the UI. Workers get the read-only subset (`?role=worker`). A task has no store of its own: it is a session, and its id is the session's. Waiting for a result is capped at 40 seconds, below the time after which MCP clients give up.

## HTTP, events and security (`index.ts`)

- REST is under `/api/v1` and documented at `/api/docs`. Terminals stream under `/ws/pty/<id>`.
- The server binds to `127.0.0.1`. Requests with a browser `Origin` are accepted only from loopback, Tauri, or an origin listed in `app.allowedOrigins` in `config.json`. That list is read at startup and cannot be changed through the API. Requests without one are allowed.
- Workspace files are path-checked and served with a sandboxing Content-Security-Policy.
- `live.ts` keeps the page's event connection. After a loss it reconnects and reloads everything.

## Desktop shell (`src-tauri`)

The Rust shell starts `dist-server/index.cjs` with the system Node, waits for `/api/v1/health`, and shows the server's page. It stops the server on exit. If the app is killed, the server notices that its parent is gone and stops too.

The window never leaves Smith. `links.ts` opens links to other sites in a new window, which the shell hands to the default browser; the shell refuses any other navigation away.

Terminals (`pty-manager.ts`) use `node-pty`, which is native and stays out of the bundle. Where it cannot be loaded they fall back to plain pipes.

## Look and feel

- The palette is "Aurora": green on near-black (`ink`), and six colours with one meaning each: `jade` primary actions, `moss` done, `sky` in progress, `plum` review, `butter` waiting for the user, `rose` failure.
- Hairlines separate surfaces, not shadows. Corners are at most 4 px.
- The chat measures its own width: the `wide:` and `roomy:` classes follow that, not the window.
- The logo is a pixel grid in `src/shared/logo.ts`. `npm run icons` makes every icon from it. App icons are full squares, because macOS frames an icon that brings its own corners.

## Tests

- `npm test` runs `tests/*.test.ts(x)`. `team.test.ts` runs whole goals with scripted workers over the real MCP endpoint and real Git repositories.
- `npm run test:validation` runs `tests/validation`, which checks the promises of the README and the design doc, section by section. `cli.validation.ts` in it also runs whole turns of the installed CLIs against `fixtures/fake-model.mjs`, a model provider with a script, so they cost nothing. `live.validation.ts` runs real agents, and only when `SMITH_LIVE` is set.
