# Smith technical architecture

Smith is a local server with a React UI, wrapped in a Tauri 2 shell. The design is described in [designs/peer-board.md](designs/peer-board.md); this document maps it to the code.

```mermaid
flowchart TB
    subgraph Client ["src/client (React 19, Vite, Tailwind)"]
        App["App.tsx: state, REST calls, WebSocket"]
        Chat["GoalChat.tsx: chat, diff card"]
        BoardUI["BoardView.tsx: columns, card detail, plan changes, turns"]
    end
    subgraph Server ["src/server (Express, ws)"]
        Routes["routes/*: sessions, goal, board, worktree, system, cost, customizations"]
        MCP["mcp-server.ts: /mcp/board, JSON-RPC, per-turn tokens"]
        Tools["board-tools.ts: tool definitions and git side effects"]
        Board["board.ts: cards and referee rules (no I/O)"]
        Store["board-store.ts, session-store.ts, session-chat.ts: persistence"]
        Sched["scheduler.ts: wakes peers, runs turns, builds prompts"]
        Team["team.ts: user input to goal/card/answer; board events to chat"]
        Git["worktree-manager.ts: session and card worktrees, diff, merge"]
        Adapters["adapters/*: one-shot turn per CLI"]
    end
    App <--> Routes
    Routes --> Team --> Board
    Sched --> Adapters
    Adapters -->|CLI connects back| MCP --> Tools --> Board
    Tools --> Git
    Board --> Store
```

## 1. The board (`board.ts`, `shared/board.ts`)

`Board` holds the cards for one session and decides whether a change is allowed. It performs no I/O and takes its clock as a parameter, so the rules are unit-tested directly (`tests/board.test.ts`).

- **Card states:** `ready`, `claimed`, `in_review`, `done`, `blocked`, `failed`, `cancelled`, `needs_user`.
- **Card kinds:** `plan`, `work`, `review`, `verify`, `merge-conflict`.
- **Versions:** `version` increases on every accepted change. `planVersion` increases only when the plan itself changes (cards created, split, edited, cancelled, blocked). Plan-editing tools must send the `planVersion` they read; a stale one is refused.
- **Log:** every accepted change produces a `BoardLogEntry` (actor, action, card, reason).
- **File scopes:** `matchesScope` and `scopesOverlap`. A trailing `/*` means the whole directory. Overlap checks err towards reporting an overlap.

Rules enforced in `claimBlocker`, `submit`, `edit`, `delegate`, `bounce` and friends correspond to section 5 of the design doc. `bounce` also raises a card's minimum tier after repeated failures at one tier, and sends a card to the user at the bounce limit.

`parseSpecTasks` reads the `smith-tasks` block at the end of a spec.

## 2. Persistence (`board-store.ts`, `session-store.ts`, `session-chat.ts`)

Everything is under the storage directory (`~/.smith`, or `SMITH_STORAGE_DIR`; tests use a temp directory):

| Path | Content |
|---|---|
| `sessions/<id>.json` | Session: repository, worktree, workers, review mode, customizations |
| `boards/<id>.json` | Board, rewritten atomically on every change |
| `boards/<id>.log.jsonl` | Append-only change log |
| `chats/<id>.json` | Session conversation |
| `specs/<id>.md` | Spec, when the goal was typed in the chat |
| `config.json` | App settings |

`BoardStore` emits `changed` after each board change. The WebSocket hub, the scheduler and `team.ts` all listen to it.

## 3. Board tools and MCP (`board-tools.ts`, `mcp-server.ts`)

`BOARD_TOOLS` lists the fourteen tools: `board_read`, `card_claim`, `card_note`, `card_submit`, `card_release`, `card_block`, `card_create`, `card_split`, `card_edit`, `card_cancel`, `card_delegate`, `proposal_answer`, `review_verdict`, `ask_user`.

`BoardTools.call` applies a tool for one peer and adds the git work:

- **claim:** creates the card's branch and worktree (`<session branch>--<card id>`). For a merge-conflict card it reuses the target card's branch and merges the session branch into it, leaving the conflict markers. For a review card it returns the diff.
  A card worked on before first gets the session branch merged in, so it sees the cards finished since; files in conflict are listed for the peer to resolve.
- **submit:** commits everything in the card worktree, refuses unresolved conflict markers, computes the diff against the session branch, refuses changes to the spec file, and passes the diff to `Board.submit`, which checks the scope and decides whether a review is needed.
- **merge:** serialised per session. A clean merge marks the card done and removes its worktree. A conflict is aborted and becomes a merge-conflict card.

`mcp-server.ts` serves the tools at `POST /mcp/board` as JSON-RPC 2.0 with one JSON response per request (`initialize`, `tools/list`, `tools/call`, `ping`). Every agent turn gets its own bearer token mapped to one peer in one session; the token is revoked when the turn ends.

If the session directory is not a real Git worktree (worktree creation failed and Smith fell back to a plain folder), cards are worked in that folder and scope checks and merges are skipped.

## 4. Scheduler (`scheduler.ts`)

`tick(sessionId)` runs on every board change, turn end and a 30-second timer. It first starts a turn for each idle peer with unanswered messages from the user (`sessionChat.unanswered`), whatever state the goal is in. The rest applies to goals in the `running` state:

1. Return expired leases and let removed peers whose reset time has passed rejoin.
2. For each idle peer whose CLI is healthy, in rotating order, ask the board for a wake reason: an open proposal on a card it holds, a claimed card to continue, or cards it may claim. Start a turn if there is one. Two peers are never pointed at the same claimable card, and a peer that was twice shown a card and left it is not woken for it again until the card changes (`Board.offerKey`) or the user writes to that peer.
3. Send cards nobody can take to the user.
4. If nothing is running: create the verify card when all cards are finished, put cards that every available peer has left to the user, record why the goal is waiting, or pause it when no peer can move any card.

`startTurn` issues the token, builds the prompt (`buildTurnPrompt`) and calls the adapter. `finishTurn` records usage, and handles the outcome: a usage limit removes the CLI and model from the team; a logged-out CLI is marked not ready; a CLI that exits before reaching the board takes out only the workers with that model in that session, until a turn succeeds or the CLIs are re-checked; another failure bounces the peer's card; two turns in a row without a board tool call are treated as a failure.

In plan mode (`brainstorm.ts`, `board.data.brainstorm`) no goal runs. `nextSpeaker` gives each planner, that is every highest-tier peer able to run, one turn per user message, and another when the draft changed after it spoke, up to three. Turns run one at a time in a scratch checkout; the only board tools allowed are `board_read` and `plan_write`. `approvePlan` in `team.ts` passes the draft to `startGoal`.

`stop` aborts the running turns and starts no more, so quitting neither leaves an agent behind nor counts against its card; the peer continues the card after a restart.

The scheduler tells the board which peers can run (`Board.canRun`). A peer that cannot is not counted as a possible reviewer or as someone to retry a failed card, and the cards it holds go back without counting as a failure. When nothing else can move, reviews that nobody able to run may do are dropped and the work is merged. In Thorough mode they are kept and the goal waits (`waitingForReview`) until a reviewer is back or the user drops them with `POST /sessions/:id/board/reviews/waive`. A card suggested to a peer is free for others as soon as that peer claims any card.

The scheduler never chooses a card for a peer or edits the plan. `turnRunner` is replaceable, which is how `tests/team.test.ts` runs scripted peers through the real board, tools and git.

## 5. Adapters (`adapters/*`)

Each adapter has `probeHealth` (a `--version` call, which spends no usage) and `runTurn`.

| CLI | How the board is attached | Status |
|---|---|---|
| Claude Code | `claude -p --output-format stream-json --mcp-config <file>`, prompt on stdin | Flags verified against the installed CLI; a full live run has not been done |
| Codex | `codex exec` with `-c mcp_servers.board.*` overrides, token in an environment variable | Verified live with CLI 0.179: a goal planned, built, tested and verified |
| OpenCode | `opencode run --format json` with inline config in `OPENCODE_CONFIG_CONTENT` | Verified live with v2.5.1 and a local model: a two-card goal, and answers to tagged messages |
| Cursor CLI | `cursor-agent -p --output-format stream-json --force --trust --approve-mcps --plugin-dir <dir>`; the per-turn plugin's `.mcp.json` holds `${env:NAME}` references, with secrets in the environment | Verified live with CLI 2026.11.22: board tool calls over the per-turn plugin |

While a CLI runs, its adapter turns the events it prints into `onActivity` calls (`adapters/activity.ts`): what the agent does, that it is alive, or that its model does not answer. The scheduler keeps the latest on the running `TurnRecord` and announces it as `turn:activity`; the client decides from its age when a turn looks stuck. Codex is not run with `--json`, so its progress text is passed on as it is.

All CLIs are spawned with real argument arrays and no shell (`process-utils.ts`). `adapters/shared.ts` recognises usage-limit and not-logged-in messages by matching text and extracts a reset time when it can.

## 6. Team (`team.ts`)

`handleUserInput` routes chat input: pass a message to the workers it tags (`shared/mentions.ts`), start a goal (first message, or after a completed goal), resume, answer the one waiting card (or the card named by an id prefix), or add a card. `reviewChanges` (`POST /sessions/:id/review`) turns comments on a diff into one card and skips that routing, so a quoted `@` or an open question cannot catch them. `startGoal` resolves the spec, parses its task list and seeds the board. `startTeamAnnouncements` turns board events into chat messages: questions, pauses, removals and rejoins, verification results and completion with a diff summary.

## 6a. Skills and MCP servers

**From the CLIs (`cli-tools.ts`).** `GET /system/cli-tools` lists what each CLI has configured in a repository. The CLI itself is asked, without a prompt: Claude Code through control requests on stdin, OpenCode 2 through a private `opencode serve`, Codex through `mcp list --json` and its app server. The Cursor CLI has nothing to ask, so its config files are read. Answers are cached for a minute and carry names, descriptions and sources only.

A session stores what is *off* per CLI (`customizations.off`), so a session or API client that never chose keeps everything. Each adapter leaves those out for the one run, never by writing to the user's configuration:

| CLI | Servers | Skills |
|---|---|---|
| Claude Code | `--settings` `deniedMcpServers` | `skillOverrides`, and `Skill(…)` deny rules for plugin skills |
| Codex | `-c mcp_servers.<id>={…,enabled=false}` | `-c skills.config=[…]` |
| OpenCode | inline config, `mcp.servers.<id>.disabled` (v1: `mcp.<id>.enabled`) | inline config, `permission.skill` |
| Cursor CLI | not possible | not possible |

Codex refuses to start on an incomplete server entry, and servers of its plugins are not in the config that `-c` is merged into. So the adapter asks `codex mcp list` for the kind of each server just before the turn and overrides it with a whole, disabled entry of that kind. Servers Codex no longer lists are not named.

**Teams (`team-presets.ts`).** A saved team (`~/.smith/teams.json`, `/teams`) holds workers, review mode and, unlike a session, what is *picked* per CLI. `offExcept` turns the picks into a session's `off` against the CLIs' current lists. The dialog does this when a team is chosen; `POST /sessions` with `team` (an id or name) does it on the server, for MCP and other API clients.

**Added in Smith (`catalog.ts`).** The catalog holds the skills and servers added through the API (saved in `catalog.json`); Smith ships none. A session stores which are on, input values for servers, and optional per-worker targets keyed `skill:<id>` or `mcp:<id>`.

`resolveFor(customizations, peerId, workdir)` works out what one worker gets on one turn: the session's own skills and servers, limited to the ones targeting that worker, with `${WORKDIR}` and `${KEY}` placeholders filled in. A server still missing an input is left out; the API refuses to save such a state in the first place. The scheduler calls it for every turn, and each adapter attaches the resulting servers in its CLI's own way (an MCP config file, Codex `-c` overrides, OpenCode inline config, a Cursor CLI plugin directory). Secret input values are masked in every API response, and a mask sent back unchanged keeps the stored value.

## 7. Git (`worktree-manager.ts`)

All Git commands run through `execFile` with argument arrays; branch names are validated. Mutating commands run only in a directory that is the root of its own worktree (`isWorktreeRoot`), so a fallback folder inside the user's repository can never cause a commit, reset or clean on that repository.

`snapshot` saves a worktree, untracked files included, as a tree object through a copy of its index. `turn-changes.ts` takes one when a peer gets a card and one before it hands the card on, so a turn's changes can be read after the card's worktree is gone. Finished turns are saved per session in `~/.smith/turns` (`turn-history.ts`). The trees are not referenced, so `git gc` removes them in time. The files panel reads diffs and files only from such trees, by object id.

`nothingToMerge` compares the tree that merging the session branch would give (`git merge-tree`) with the tree of the base branch, which also recognises squash merges. `GET /sessions/merged` uses it for **Clean up**.

## 8. HTTP, WebSocket and security (`index.ts`)

- REST under `/api/v1` (see `/api/docs`), the board for agents under `/mcp/board`, public management under `/mcp`, the built UI as static files.
- WebSocket events: `board:updated`, `chat:message`, `turn:started`, `turn:activity`, `turn:ended`, `cost:updated`, `session:state` (`session-state.ts`: what a session wants from the user, for the sidebar and notifications) and a `ping` every 20 seconds; terminal streams under `/ws/pty/<id>`.
- Terminals (`pty-manager.ts`) are shells on a real TTY through `node-pty`, drawn by xterm.js in `TerminalPanel.tsx`. They belong to the server, which keeps the last output, so a page attaches again after a reload. `node-pty` has native code and stays out of the bundle: `scripts/copy-native.mjs` puts it in `dist-server/node_modules`. Where it cannot be loaded, terminals fall back to plain pipes.
- `live.ts` keeps the page's one event connection: it retries, treats 45 seconds of silence as a lost connection, and has the page load everything again once it is back.
- The server binds to `127.0.0.1`. Requests and WebSocket connections carrying a browser `Origin` are accepted only from loopback or Tauri origins. Requests without an `Origin` (the desktop shell, agent CLIs, tests) are allowed.
- Files served from a session workspace are path-checked against the real worktree and repository paths and sent with a sandboxing Content-Security-Policy.

## 9. Desktop shell (`src-tauri`)

The Rust shell starts `dist-server/index.cjs` with the system Node, waits for `/api/v1/health`, then points the webview at `http://127.0.0.1:4100`. It kills the server on exit. If the app itself is killed, the server notices that its parent is gone and stops (`SMITH_DESKTOP`), so an updated app never meets the server of the old one. `capabilities/notifications.json` lets that page show system notifications and nothing else.

## 10. Look and feel

- **Palette** (`tailwind.config.js`): a pure black page, neutral greys named `ink` for text, surfaces and lines, and six colours that each carry one meaning: `mint` done and ready, `sky` in progress, `peach` review, `butter` waiting for the user, `rose` failures, `lav` primary actions and focus. Scales run from dark to light: fills use 50 to 200, dots 400, text on fills 600 to 700. Surfaces are told apart by hairlines (`shadow-soft`), not shadows. Corners are at most 4 px; `rounded-full` is for dots only.
- **Mascot** (`src/shared/logo.ts`): a 24 x 24 pixel grid and its palette. It is drawn as one SVG path per colour over a solid tile, with a slight overlap between colours, so no hairline seams appear at fractional scales such as phone pixel ratios. `Logo.tsx` draws it in the app; `npm run icons` writes `public/logo.svg`, `public/icon.png` and `docs/images/logo.png` from it and then regenerates the Tauri app icons.
- **Room**: a terminal at the right or the sidebar can leave a session little space in a wide window, so `GoalChat` measures its own width and the `wide:` and `roomy:` classes follow that, not the window.
- **Phones**: below 768 px the sidebar becomes a drawer opened from the logo, the chat and board become tabs, text fields use 16 px so iOS does not zoom in on focus, and the layout respects the screen's safe areas.
- **Screenshots** (`docs/images`): taken from `scripts/demo-server.ts`, which starts the server with two sample sessions and scripted workers, so no agent CLI runs, and retaken with `scripts/screenshots.ts`.

## 11. Tests

`npm test` runs Vitest:

- `tests/board.test.ts`: scopes, spec parsing and every referee rule.
- `tests/team.test.ts`: whole goals with scripted peers over the real MCP endpoint and real Git repositories: planning, replanning, review by another peer, scope and spec refusals, merge conflict and resolution, usage-limit removal and rejoin, questions to the user, failure escalation, and requests added mid-goal.
- `tests/hardening.test.ts`: origin policy, shell-free spawning, worktree safety, file endpoint, pricing.
- `tests/system-config.test.ts`, `tests/cost-engine.test.ts`, `tests/model-discovery.test.ts`.

Port binding is required, so the suite does not run inside a sandbox that blocks local listeners.


## Tasks, management and integrations

`smith-tools.ts` defines management tools with Zod argument schemas. `smith-mcp.ts` serves them using the MCP SDK’s stateless Streamable HTTP transport, with one Server/transport per POST and JSON responses. There is no authentication or MCP session state; GET/DELETE return 405, accepted notifications return 202. It shares the loopback/origin boundary with the REST API. Tool execution calls the same REST services as the UI; mutation events refresh connected UIs. Board turns retain their own authenticated endpoint at `/mcp/board`.

`tasks.ts` (`/tasks`) is what other coding agents use, through `task_assign`, `task_result` and `task_send`. A task has no store of its own: it is a session, and its id is the session's. `task_assign` creates the session with a saved team or with agents given for it, starts the goal, and removes the session again if the goal cannot start. `stateOf` derives one state from the board, the running turns and the chat, and `next` tells the caller what to do in it. `GET /tasks/:id?wait=` holds the answer for up to 40 seconds while the team works, below the time after which MCP clients give up on a call. `SMITH_INSTRUCTIONS` is sent as the MCP server instructions, to user clients only.

`workspace.ts` browses local directories and Git refs without checkout changes. The session form uses it for the folder browser and branch dropdown. `skill-import.ts` stages complete packages from local files or remote repositories/URLs, rejects symlinks and oversize imports, and uses immutable content hashes covering resources as well as SKILL.md. Enabled skill instructions and package paths are included in worker prompts.

`mcp-connections.ts` stores OAuth client registration, discovery state, PKCE verifiers and tokens privately in `mcp-oauth.json`. The SDK handles protected-resource/authorization-server discovery, registration, code exchange and refresh. Random state expires in ten minutes and callbacks are single-use. Servers may also use pre-registered clients. Tokens are keyed by server id and endpoint, never returned by the API, and refreshed through a per-connection lock.

Remote worker MCP configurations point to `/api/v1/sessions/<id>/mcp/<serverId>/proxy`. The broker forwards JSON or SSE responses, protocol/session headers and resolved static headers, adds current OAuth authorization, and retries once after an upstream 401. This gives all three harnesses the same refresh behavior. Stdio definitions retain their native command/args/env format. The scheduler always adds Smith’s own management endpoint, and installed skill resources stay available to active turns across re-imports.

`tests/smith-management.test.ts` exercises an external SDK client without auth, actual Git fixtures, complete skill imports, stdio MCP, OAuth discovery/registration/PKCE/refresh, broker tool calls, callback replay, and credential masking. `tests/tasks.test.ts` runs the task tools as an outside agent would, with scripted workers. The OAuth provider is a local controlled fixture, not a certification against every vendor.
