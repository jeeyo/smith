# Smith user manual

Smith runs a team of coding agents on a goal you state. The agents are the CLIs you already have (Claude Code, Codex, OpenCode, Cursor CLI), using the logins those CLIs already hold. Nobody leads the team. The agents coordinate through one shared board that you can watch and steer.

## 1. Before you start

- Node.js 22 or later, and Git.
- At least one agent CLI installed and logged in. Smith finds `claude`, `codex`, `opencode` and `cursor-agent` on your `PATH`, and the `codex` inside the ChatGPT and Codex desktop apps; you can set exact paths in **App settings → Agent Binaries**.
- A local Git repository to work in.

Start the app from source with `npm run tauri:dev`, or run `npm run server` and `npm run dev` in separate terminals. The development UI with live reload is at `http://localhost:5173` and the API reference at `http://localhost:4100/api/docs`. After `npm run build`, the server also serves the built UI at `http://localhost:4100`.

The server listens on `127.0.0.1` only. Set the `HOST` environment variable if you deliberately want it reachable from other machines.

## 2. Sessions

A session is an isolated Git worktree plus a team of workers. Create one with **New Session**:

- **Name** and **repository path**. Smith creates a branch `smith/<name>-<id>` and a worktree for it under `.worktrees/` in the repository. Your own checkout is not touched while the team works; `.worktrees/` is added to the repository's local `.git/info/exclude`, so it does not show up in `git status`. Merging the session into its base branch is the exception: it checks out the base branch in your repository and merges there.
- **Browse** opens a folder selector. **Base branch** lists local and remote Git branches and initially selects the current branch.
- Use the root of an existing Git repository and a base branch with at least one commit. If creation fails, the dialog keeps your entries so you can correct the path or branch and retry.
- **Workers.** Each worker is a CLI and a model, for example Claude Code on Opus. Add as many as you like, including several on the same CLI. All workers are peers.
- **Tier.** A number from 1 to 3 saying how capable the worker's model is. Smith suggests one from the model name and you can change it. Tiers only matter if you mix stronger and weaker models: a card can require a minimum tier.
- **MCP servers and skills.** Once the repository is chosen, Smith asks the CLIs of your workers what they have configured: your own servers and skills, those of your plugins, and those of the repository. Nothing is picked to begin with. Pick what this session needs; its workers go without the rest, and your CLI configuration is not changed. A server or skill that several CLIs know by the same name is one entry.
- **Review mode** (section 6).
- **Team.** A saved combination of all of these: workers with their models and tiers, servers and skills, and review mode. Fill in the dialog, choose **Save as a new team** and give it a name; from then on, choosing it fills in the dialog. What you change afterwards applies to this session only, unless you choose **Save changes**. A team goes without any server or skill it does not name, also in a repository that brings its own. Those it names but the current repository lacks are listed and left out. Changing or deleting a team does not affect sessions started with it.

![The new-session dialog: name, repository, workers with tiers, and review mode](images/new-session.png)

The sidebar says which sessions want something from you: **Needs you**, **Plan ready**, **Paused**, or **Finished** until you have looked. Sessions another agent started are grouped under **From other agents**, with the name of the program that started them.

**Clean up** above the list selects the finished sessions that have nothing left to merge, also after a squash merge. Look the selection over, then delete it. Their branches stay in the repository.

Workers on the same CLI and model share one subscription limit. More workers on one subscription reach that limit sooner; they do not add capacity.

## 3. Stating a goal

There are three ways to start, chosen above the message box:

- **Build.** The team starts on it now. Send a goal or a finished plan.
- **Plan.** Your strongest workers think it through with you first (see below).
- **Ask.** One of the strongest workers answers, for example with a code review, an explanation or a summary of a document. No goal starts and no files are changed. Tag workers to choose who answers.

### Planning together

Select **Plan** and say what you have in mind. Every worker of the highest tier on the team that can run takes part. They speak one after another, read what the others said, look things up in the repository, and share one draft. When a draft is ready the chat shows it, with any questions only you can answer. Reply as often as you like.

Once a planner has written a draft that leaves nothing open, the others only check it: they pass it, or name what is wrong with it and correct that. A planner whose colleague changes the draft looks at it again, so a draft presented as ready names the workers that have seen it and stand behind it. Nothing is built, and there are no cards, until you press **Start implementing** or type `start implementing`. The draft then becomes the spec, its task list becomes the cards, and the whole team works on it. **Stop planning** drops it.

Planning is possible while no goal is under way.

### Sending a goal or a plan

Drop a text file on the chat, or attach it with the paperclip. With **Build** it is the plan to carry out; with **Plan** it is the first draft to discuss; with **Ask** it is something to read.

Typed into the box, two forms work:

- **Plain words.** Smith saves them as the spec. The first card on the board asks the team to break the goal into cards.
- **The path of a spec file in the repository**, for example `docs/designs/feature.md`. If the spec ends with a task list, those tasks become the first cards directly.

A task list is a fenced block tagged `smith-tasks` at the end of the spec:

````
```smith-tasks
{
  "verify": ["npm test"],
  "tasks": [
    { "id": "types", "title": "Token types", "description": "...",
      "acceptance": ["types compile"], "fileScope": ["src/auth/types.ts"] },
    { "id": "guards", "title": "Route guards", "description": "...",
      "acceptance": ["guards reject expired tokens"], "fileScope": ["src/auth/guards.ts"],
      "dependsOn": ["types"], "review": true }
  ]
}
```
````

`verify` lists the commands that prove the goal is met. `review: true` forces a review of that card in Normal mode. `minTier` restricts a card to stronger workers.

`fileScope` takes paths and patterns: a folder covers everything in it, `.` covers the whole repository, and `src/*.{ts,tsx}` and `src/**/*.test.ts` work as in a shell.

If the block is not valid JSON or none of its tasks can be used, the goal does not start and the chat says what is wrong. A single task without a title or acceptance criteria is left out, and the chat names it.

The spec is yours. Workers can read it but cannot change it; a card whose changes touch the spec file is refused.

## 4. The board

![A goal in progress: the chat on the left, the board on the right](images/board.png)

On a phone the chat and the board are two tabs, and the sessions list opens from the logo in the top-left corner.

<p>
  <img src="images/mobile-chat.png" alt="The chat on a phone" width="240" />
  <img src="images/mobile-board.png" alt="The board on a phone" width="240" />
</p>

The board is on the right of the chat. Each card shows its id, title, owner, file scope and state.

| State | Meaning |
|---|---|
| Ready | Can be claimed. Blocked cards also sit here until what they wait for is finished. |
| In progress | Claimed by one worker. |
| In review | Submitted; waiting for another worker's review or for the merge. |
| Done | Merged into the session branch, or cancelled. |
| Needs you | Waiting for your answer. Shown above the columns. |

Card kinds: **plan** (break the goal into cards), **work**, **review** (check another worker's card), **merge-conflict** (resolve a merge that conflicted) and **verify** (the final check).

Click a card to see its acceptance criteria, scope, dependencies, branch, and its thread: every note, proposal, decision and question on that card, in order.

Above the board:

- **Team.** One chip per worker. A spinner means it has a turn running; a greyed chip means it is away for a usage limit.
- **Plan changes.** The change log: who changed the plan, what they did and why.

  ![The plan-changes log, newest first, with the reason for each change](images/plan-changes.png)

- **Turns.** Each agent run, with its outcome. A running one shows what the agent is doing, as does the chat (see below). **View changes** shows what it did to the files.

## 5. How the team works

While a turn runs, the chat shows what the agent last did and for how long it has been at it. The line turns yellow when the CLI reports that its model does not answer, with the reason, or when there has been no sign of life for two minutes. A local model that has much to read may need that long. What Codex shows is rougher, because Smith passes on its progress text as it is.

Workers run in short turns. Each turn starts with no memory: the worker is given the goal, one line per card, and the full thread of the card in hand. Anything a worker learns has to be written on a card, which is why the threads are worth reading.

In a turn a worker can:

- claim a ready card, do the work in the card's own worktree, and submit it;
- add, split, edit or cancel cards when the plan is wrong;
- block its card on another card it needs first;
- hand a card back, or offer it to a named worker;
- propose a change to a card someone else holds, which that owner accepts or rejects;
- ask you a question.

The server does not decide who does what. It enforces rules:

- The first claim on a card wins, and a worker holds one card at a time.
- Two cards in progress cannot have overlapping file scopes.
- When a card is submitted, Smith commits the worker's changes and compares them with the card's file scope. Changes outside the scope are refused.
- A review is never done by the card's author.
- A card cannot be handed back to someone who already passed it on, and can be handed on at most twice.
- A worker that fails a card does not get the next attempt while another worker is free.
- A lease expires after 20 minutes without a turn, and the card returns to the board.
- A worker that keeps a card for 3 turns in a row without changing any of its files loses it; the card returns to the board.
- Until a worker claims a card, it works in its own scratch copy of the session branch, which is reset before each such turn. Nothing written there reaches the session branch.

When a card is done its branch is merged into the session branch. If the merge conflicts, it is aborted and a merge-conflict card is opened for a worker to resolve.

## 6. Review modes

| Mode | Which cards are reviewed by another worker |
|---|---|
| Fast | None. |
| Normal | Cards that change more than 150 lines or 5 files, cards the spec marked, cards whose author asked, and cards that came back at least once. |
| Thorough | All. If nobody can review, the work waits (section 8). |

Change the mode at any time from the board header; it applies to cards submitted afterwards. With a single worker there is nobody else to review, so no cards are reviewed.

In every mode, once all cards are finished, one worker runs the spec's verify commands and reports each exit code. The goal is complete when that passes and no new cards were added meanwhile; otherwise the new cards are worked and verification runs again. If it fails, the worker creates cards for what is wrong and the team continues.

## 7. When the team needs you

![A card waiting for the user, with its thread and an answer box](images/card-question.png)

A card moves to **Needs you** when:

- a worker asks a question, including whenever the spec looks wrong or incomplete;
- a card has come back three times without being finished;
- every worker that could take a card has looked at it and left it; the question quotes what they said;
- nobody has taken a card for 30 minutes while workers were idle;
- no worker on the team meets the card's minimum tier (lowering the tier on the card also releases it).

The question appears in the chat and on the card. Answer on the card, or just type in the chat if only one card is waiting. With several waiting, start the message with the card id, for example `c4: use JSON`.

Anything else you type while a goal is running becomes a new card for the team, unless it tags a worker.

### Notifications

Smith can tell you when a team asks something, finishes, pauses or cannot go on while you are looking at something else. In the desktop app this is on, and macOS asks for permission at the first notification. In a browser, switch it on under **Settings → App & Workspace** or with **notifications** in the command palette. The window title counts the sessions that wait for you.

If the page loses its connection to Smith, it says so and tries again by itself.

### Talking to one worker

Tag a worker by name anywhere in a message, for example `@claude-1 why did you split c4?`. Typing `@` lists the workers. The message goes to that worker and not onto the board, and the worker answers in the chat under its name. Tag several to ask them all.

This works at any time, also before a goal is set or while it is paused. A worker in the middle of a turn reads the message when that turn ends. While a goal is running you can also ask it to act: it can note, edit, claim or create cards. What you and a worker said to each other is carried into its later turns.

The goal **pauses** when every card was cancelled and so nothing was done, when the team has used its plan-edit budget (40 edits), or when no worker can move any open card. Read the reason on the board, then press **Resume** or type `resume`.

## 8. Usage limits

When a CLI reports that its subscription limit is reached, every worker on that CLI and model leaves the team. Their cards go back to the board without counting as failures, and the work already on each card's branch is kept for whoever takes it next. The other workers carry on.

A worker that is logged out, or whose CLI does not start (a wrong model name, for example), is skipped in the same way, and the chat says why. Fix it, then press the re-check button in the top bar. If only the author of a card can still run, there is nobody to review it. In Normal mode it is merged without a review; the chat names it, and the final verification still runs. In Thorough mode it waits: the review starts by itself once another worker is back, or choose **Merge without review**.

A worker rejoins by itself: at the reset time when the CLI gives one, otherwise after ten minutes, when it is given a turn to try. If it is still limited it leaves again.

If every worker is away, the goal waits and the board shows the earliest reset time.

Smith recognises a usage limit by matching the CLI's error text. If a CLI changes its wording, the turn is treated as an ordinary failure instead.

If a CLI fails before reaching the board, Smith stops scheduling that harness and shows its error. Correct the CLI configuration, then re-check the agent CLIs to try again.

## 9. Changes and files

The file button in the top bar opens a panel beside the chat, in the board's place:

- **This branch.** Everything on the session branch that differs from its base branch, file by file. Unfinished cards are not on the branch yet.
- **Last turn.** What the last turn that changed files did, also after its card was merged. Choose an earlier turn from the list. The last 100 turns of a session are remembered, also after a restart; Git clears away the files of old turns after some weeks.
- **Markdown.** Every Markdown file on the branch, to read in full with its images, diagrams and links. **Read** on a changed Markdown file opens it the same way.
- **Plan.** The draft, while you are planning.

To open any other file on the branch, type part of its name in the command palette.

![A comment on a line of the diff, ready to send](images/diff-comment.png)

**Comments.** Move over a line of a diff and press the button at its left to comment on it. Comments collect until you press **Send to team**; they become one card with the file and line of each. If the goal is already finished, sending them starts the team again.

## 10. Finishing

![A verified goal with the diff summary and the merge button](images/goal-complete.png)

When the goal is verified, the chat shows the diff summary of the session branch against its base branch, with two actions:

- **Merge into `<base>`** merges the session branch into the base branch in your repository. If that merge conflicts it is aborted and reported; nothing is left half-merged.
- **Discard uncommitted** resets uncommitted changes in the session worktree.

Deleting a session removes its worktrees and its board. The session branch stays in the repository.

## 11. Settings

![Settings: paths to the agent CLIs](images/settings.png)

- **Agent Binaries:** paths to `claude`, `codex`, `opencode` and `cursor-agent`, with a check that each exists.
- **App & Workspace:** Git path, default repository path, server port, display currency. A new server port takes effect when the app restarts; the desktop app reads it at launch (the `PORT` environment variable overrides it).
- **Skills and tools** (sliders icon, per session). Changes apply from each worker's next turn.
  - **From your agent CLIs** is the list from the new-session dialog. A server or skill you add to a CLI later, or a worker on a CLI that was not in the session when you picked, starts with everything on; change that here.
  - Skills that come with a CLI itself are not listed and stay available. Claude Code still names an unpicked plugin skill to the worker, but refuses to run it. The Cursor CLI cannot be limited per session: its workers use all it is configured with. Listing needs OpenCode 2 or later.
  - The rest of the panel holds what you add in Smith, on top of what the CLIs have.
  - **Skills** are conventions added to the worker's instructions.
  - **MCP servers** support local commands (stdio) and remote Streamable HTTP endpoints, for Claude Code, Codex, OpenCode and Cursor CLI workers alike. Use **Add third-party MCP server**, enter the command and JSON arguments/environment or endpoint and optional JSON headers, then enable it and Apply. Remote connections run through Smith’s credential broker. A server that needs a value asks for it and cannot be switched on without it. Secret values are stored with the session on this machine and shown masked.
  - Each skill or server applies to all workers, or to the ones you pick under it.
  - **Install a third-party skill** accepts a local skill directory, a `SKILL.md` path, a direct Markdown URL, or a GitHub/GitLab repository/subfolder URL. It immediately enables the skill in this session. Full packages include `scripts/`, `references/` and `assets/`; importing does not execute scripts. Imports are limited to 10 MiB/1,000 files and reject symlinks. A repository URL must point to a directory containing `SKILL.md`.
  - For an HTTP server with **Use OAuth**, click **Connect OAuth**, then **Authorize in browser**. Smith discovers the provider and uses PKCE. If dynamic registration is unavailable, enter the provider’s client ID, optional secret and scope when adding the server. Register `http://127.0.0.1:4100/api/v1/mcp/oauth/callback` as the redirect URI (substitute the configured port). **Test connection** lists available tools; **Disconnect** forgets saved OAuth credentials. Access tokens refresh in Smith without passing them to agent CLIs.
  - Skills and servers are kept in `~/.smith/catalog.json`; copied skill packages live in `~/.smith/skills/`. OAuth credentials live in `~/.smith/mcp-oauth.json`. Credential-bearing files use owner-only permissions. API responses mask credentials.

Settings are stored in `~/.smith/config.json`. Sessions, boards, chats and specs typed in the chat are under `~/.smith/`.

## 12. Cost figures

Claude Code reports real token usage for each turn, and Smith prices it from its pricing table. Codex, OpenCode and Cursor CLI turns report no usage, so they add nothing to the totals. The figure is an estimate of what the tokens would cost at list prices, not a charge.

## 13. Known limits

- OpenCode 2 turns use a private server so each worker receives its own board connection and credentials. OpenCode 1 uses its original one-shot run mode.
- Codex turns use managed approval within its workspace sandbox and honor local policy. Claude Code, OpenCode and Cursor CLI can run commands and change files anywhere your user account can (Cursor CLI turns run with `--force`; its own sandbox setting still applies).
- Cursor CLI turns attach the board through a temporary local plugin (`--plugin-dir`). Log in first with `cursor-agent login`. Use repositories and machines where that is acceptable.
- File scopes are checked when a card is submitted, not while the worker is editing.


## Commands and terminals

Press **⌘⇧P** (**Ctrl+Shift+P** on Linux and Windows) for the command palette, type part of a command and press Enter. It has terminals, new and existing sessions, the board and files panels, pausing a goal, settings and more.

| Shortcut | What it does |
|---|---|
| ⌘⇧P | Command palette |
| Ctrl+Shift+` | Create new terminal |
| Ctrl+` | Show or hide the terminal panel |

A new terminal opens in the session's worktree, where the team's finished work is; **Create new terminal in the repository** opens one in your own checkout. The panel sits at the bottom or at the right: use the button at its top right or **Move terminal** in the palette, and drag its edge to resize it. Smith remembers both. Hiding the panel or reloading the page keeps the shells running; closing a tab or quitting Smith ends them.

![A terminal below the chat and the board](images/terminal.png)

Select output in a terminal and press **Send to team** to attach it to your next message.

## Hand work to a team from another coding agent

Claude Code, Codex or any other MCP client can give a task to a Smith team and collect the result. Smith has to be running. Connect it once (the commands are also under **Settings**, on the App & Workspace tab):

```bash
claude mcp add --transport http --scope user smith http://127.0.0.1:4100/mcp
codex mcp add smith --url http://127.0.0.1:4100/mcp
```

Keep the name `smith`: Smith's own workers get a read-only server under that name, which takes the place of yours, so a worker cannot hand its work to yet another team.

Then ask your agent in plain words, for example:

> Have my "Reviewers" team in Smith review the last commit.

> Save a Smith team called "Pair" with one Claude Opus and one Claude Sonnet, and give it docs/plan.md.

| Tool | What it does |
|---|---|
| `teams_list`, `team_save` | Lists the saved teams, or saves a new one. These are the teams of the New session form. |
| `task_assign` | Gives a task to a saved team, or to agents named for this task only, and returns a `taskId` at once. Mode `ask` gets an answer, such as a review, and changes no files. |
| `task_result` | The state, a summary per card, answers, changed files and the branch. `waitSeconds` (at most 40) waits while the team is working. |
| `task_send` | Answers a question of the team, or sends a follow-up to the same team. |

Each task is a session of its own: it shows up in the sidebar, where you can follow it, answer questions and stop it. The team starts from the last commit of the base branch, so changes you have not committed are not seen. Finished work stays on the session's branch until you, or your agent when you ask it to, merge it. Assigning a task uses your agent subscriptions like any other goal.

Messages, board descriptions and result summaries render Markdown, including tables, fenced code with copy buttons, and Mermaid diagrams. Raw HTML is sanitized.

## External MCP clients

Smith serves a **stateless Streamable HTTP MCP endpoint with no authentication** at `http://127.0.0.1:4100/mcp`. Each POST is independent; there is no MCP session ID or persistent GET stream. The default server binds to loopback and validates browser origins. External local clients need no bearer token:

```json
{
  "mcpServers": {
    "smith": { "type": "http", "url": "http://127.0.0.1:4100/mcp" }
  }
}
```

Use your client’s Streamable HTTP configuration format. Append `?sessionId=smith-...` to supply a default session, or pass `sessionId` to each tool. `tools/list` describes the complete argument schemas. Besides the task tools above, there are tools for folder/branch/model discovery, session creation and worker changes, goals and boards, skill installation, MCP registration/connection/testing, customization targeting, and worktree diff/commit/merge/discard. These tools can change local repositories; clients have the same management access as the local UI. Board workers are given the read-only subset (`?role=worker`): they cannot answer card questions, change the team or goal, or commit, merge or discard.

All Smith workers receive this endpoint as the `smith` MCP server. Their peer-specific board tools use the separate `/mcp/board` endpoint with short-lived per-turn tokens.
