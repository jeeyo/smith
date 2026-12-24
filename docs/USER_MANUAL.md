# Smith user manual

## 1. Before you start

You need Git, Node.js 22 or later, a local Git repository with at least one commit, and at least one agent CLI installed and logged in: `claude`, `codex`, `opencode` or `cursor-agent`. Smith looks for them on your `PATH`; you can set exact paths under **Settings → Agent Binaries**. Homebrew installs Git and Node.js with the app.

## 2. Sessions

A session is a team of workers with its own Git worktree and branch. Create one with **New Session**:

![The new-session dialog: name, repository, workers with tiers, and review mode](images/new-session.png)

- **Repository.** The session gets a worktree under `.worktrees/` in it. Your own checkout stays as it is until you merge.
- **Work on.** Either of:
  - **A new branch**, `smith/<name>-<id>`, made from the base branch you choose.
  - **An existing branch**, to review it, fix it or carry on with it. See below.
- **Workers.** Each is a CLI and a model. The models come from the CLI itself, so update the CLI to get newer ones; if it gives no list, type the model. You can add several on the same CLI, but workers on the same CLI and model share one subscription limit.
- **Tier.** How capable the worker's model is, from 1 to 3. It only matters when you mix strong and weak models: a card can require a minimum tier, and reviews go to a worker of at least the author's tier if one is free. Every worker starts at 2, so set it yourself.
- **MCP servers and skills.** Smith lists what your CLIs have configured. Nothing is picked at first; pick what this session needs and the workers go without the rest. Your CLI configuration is not changed.
- **Review mode.** See section 6.
- **Team.** Choose **Save as a new team** to keep this combination under a name. Later changes in the dialog apply to that session only, unless you choose **Save changes**.

### Working on an existing branch

Choose the branch and what to compare it with, usually `main`. **This branch** in the files panel then shows everything on it from the start, and the workers are told where to look, so you can ask for a review right away.

- **Finished cards are committed straight to the branch**, not to one you merge later. The files panel names the commit the session started from, in case you want to go back to it.
- Git allows a branch to be checked out in one place only. If you have it open yourself, switch to another branch first. You can check it out again once the session is deleted; the commits stay.
- A branch that only the remote has, such as `origin/feat/x`, gets a local one that tracks it. Smith never pulls, and pushes only when you press the button for it.
- The main branch cannot be chosen. Start a new branch from it instead.

The sidebar shows which sessions want something from you: **Needs you**, **Plan ready**, **Paused** or **Finished**. **Clean up** selects finished sessions with nothing left to merge, for you to look over and delete. Deleting a session removes its worktrees and board but keeps its branch.

## 3. Stating a goal

Choose a mode above the message box:

- **Build.** The team starts now.
- **Plan.** Your strongest workers think it through with you first.
- **Goal.** The team keeps trying until checks you give pass.
- **Ask.** One strong worker answers. No files are changed.

You can also drop a text file on the chat: the plan to build, a draft to discuss, or something to read, depending on the mode.

### Planning together

The workers of the highest tier speak one after another and share one draft. The chat shows the draft with the questions only you can answer. Reply as often as you like. Nothing is built until you press **Start implementing**; **Stop planning** drops the draft.

### Working until a check passes

**Build** does the work you describe once and verifies it. **Goal** is for an outcome that may take several attempts, such as getting a test suite to pass or finishing a migration. Beside the goal you give:

- **Done when these succeed:** commands, one per line. The goal is met when all of them exit with 0.
- **Don't touch:** files no worker may change, as paths or patterns such as `tests/**`. Protect whatever decides whether the checks pass: the tests, their configuration, and a script the checks call. `npm test` runs what `package.json` says, so a worker could otherwise change that too.
- **Ask me after:** the rounds and minutes the team may use before it stops and asks you. Minutes count only while the team can work, not while it waits for you or for a login.

Smith runs the checks itself; no worker reports on them. It runs them once before any work. If they pass already, nothing is started, because they cannot show when the goal is met. Otherwise a worker reads what failed and what was tried before, and plans the next round as a few cards. When those are merged, the checks run again.

They run in a clean checkout of the session branch, so begin with the install command if they need one, such as `npm ci`. What Git ignores is kept there from round to round. They run without a shell: `&&`, pipes and variables belong in a script. A check that runs for 30 minutes has failed.

Above the board you see the round, the checks and what is left. **Show rounds** lists what each round tried and the output of failing checks. The goal pauses when the rounds or minutes are used up, when a round changed nothing, when a check cannot be started, or when a protected file changed without a card. Then:

- **Resume** goes on. If the rounds or minutes were used up, the team gets as many again.
- A message from you becomes the next round.
- **Stop here** ends the goal. What is finished stays on the branch.

### Specs with a task list

A goal in plain words is enough: the team breaks it into cards itself. To decide the cards yourself, send the path of a spec file in the repository that ends with a `smith-tasks` block:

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

- `verify`: the commands that prove the goal is met.
- `acceptance`: required for every task.
- `fileScope`: the files the task may change. A folder covers everything in it, `.` covers the whole repository, and patterns such as `src/**/*.test.ts` work.
- `review: true` asks for a review in Normal mode, and `minTier` keeps weaker workers off the task.

Workers can read the spec but never change it.

## 4. The board

![A goal in progress: the chat on the left, the board on the right](images/board.png)

| State | Meaning |
|---|---|
| Ready | Can be claimed, or waits for another card to finish. |
| In progress | Claimed by one worker. |
| In review | Waiting for a review or for the merge. |
| Done | Merged into the session branch, or cancelled. |
| Needs you | Waiting for your answer. |

Click a card for its acceptance criteria, file scope and thread: every note, decision and question on it. Above the board are the **Team**, the **Plan changes** with the reason for each, and the **Turns** the workers have run.

![The plan-changes log, newest first, with the reason for each change](images/plan-changes.png)

On a phone the chat and the board are two tabs, and the logo opens the session list.

<p>
  <img src="images/mobile-chat.png" alt="The chat on a phone" width="240" />
  <img src="images/mobile-board.png" alt="The board on a phone" width="240" />
</p>

## 5. How the team works

Workers run in short turns without memory of earlier ones, so what they learn is written on the cards. The chat is shared: each worker is shown the recent part and can look up and search the rest, also what you and another worker said. In a turn a worker can claim a card and do it, change the plan, hand a card on, or ask you something. Smith does not decide who does what; it enforces rules:

- One worker per card, one card per worker, and no overlapping file scopes.
- Changes outside a card's file scope are refused.
- A card is never reviewed by its author.
- A card goes back to the board when a turn fails, or after 3 turns in a row that change no files.
- A turn may take as long as it needs. It is ended only when the CLI gives no sign of life for 30 minutes.

A finished card is merged into the session branch. A merge that conflicts becomes a card of its own.

The chat shows what each running worker is doing. The line turns yellow when the model does not answer or there has been no sign of life for two minutes; a local model with much to read may need that long.

**Cancel** beside a worker, there or under **Turns**, ends what it is doing now. Its card moves to **Needs you** with the work so far kept, and is taken up again when you say how to go on. The worker stays on the team and may take another card; to stop everyone from starting anything new, pause the goal.

## 6. Review modes

| Mode | Cards reviewed by another worker |
|---|---|
| Fast | None. |
| Normal | Cards that change more than 150 lines or 5 files, came back at least once, or were marked for review. |
| Thorough | All. |

You can change the mode at any time; it applies to cards submitted afterwards. With one worker, no cards are reviewed.

In a team of mixed tiers, a review is kept for up to five minutes for a free worker of at least the author's tier. If none is free, or none takes it in that time, any worker but the author may do it.

In every review mode a worker runs the verify commands at the end; in Goal mode Smith runs your checks instead. The goal is complete when they pass; otherwise the team continues.

## 7. When the team needs you

![A card waiting for the user, with its thread and an answer box](images/card-question.png)

A card moves to **Needs you** when a worker has a question, when it has come back three times, when nobody can or will take it, or when you cancelled the work on it. Answer on the card, or in the chat. If several cards wait, start with the card's id: `c4: use JSON`.

Other messages during a running goal become new cards. To talk to one worker instead, tag it: `@claude-1 why did you split c4?`. This works at any time; a busy worker answers when its turn ends. If a message opens with tags, only those workers answer, and any it tags later are just mentioned: `@claude-1 is what @codex-1 proposed valid?` goes to `claude-1`. To write to several, tag them all at the start, or each at the start of a line.

`@ALL` tags every worker, and `@TIER1`, `@TIER2` and `@TIER3` the workers of that tier: `@TIER3 what could go wrong with this plan?`. Each of them answers in a turn of its own, so on a large team this uses more of your subscriptions. Groups are written in capitals; workers' names are always in lower case.

A goal **pauses** when it cannot go on, for example after 40 changes to the plan. Making the first plan does not count. The board says why. Press **Resume** or type `resume`.

Notifications tell you about questions, pauses and finished goals. The desktop app asks for permission at the first one. In a browser, switch them on under **Settings → App & Workspace**.

## 8. When a CLI stops working

- **A worker steps away** when its CLI fails, whether it reached a usage limit, is logged out or cannot be reached. Its card goes back to the board, with the work kept, and the chat shows what the CLI said.
- **It tries again by itself,** after a minute at first and later every 30 minutes. If the CLI needs something from you, such as a login, do that and press the re-check button in the top bar. Clicking the CLI's name there opens its login in the terminal.
- **Nobody left to review.** In Normal mode the card is merged without a review and the chat names it. In Thorough mode it waits for a reviewer, or for you to choose **Merge without review**.

## 9. Changes and files

The file button in the top bar opens a panel with:

- **This branch:** everything that differs from the base branch. Unfinished cards are not included.
- **Last turn:** what one turn changed. Choose an earlier one from the list.
- **Markdown:** the Markdown files on the branch, to read.
- **Plan:** the draft, while you are planning.

Press the button left of a diff line to comment on it. **Send to team** turns your comments into one card, also after the goal has finished.

![A comment on a line of the diff, ready to send](images/diff-comment.png)

The download button in the top bar saves the session's whole conversation as a JSON file. The desktop app puts it in your Downloads folder and shows it there.

## 10. Finishing

![A verified goal with the diff summary and the merge button](images/goal-complete.png)

- **Merge into `<base>`** merges the session into its base branch. If the base is checked out somewhere, in your repository or in another session's worktree, Smith merges there; otherwise it first switches your repository to it. A merge that conflicts is undone and reported. If an unfinished merge is already there, Smith leaves it alone and says so. When the base is a remote's branch, such as `origin/main`, the merge goes into your local branch of that name, which Smith creates if you have none. Nothing is pushed.
- **Push branch to `<remote>`** pushes the session's branch, for example to open a pull request from it. It never forces: if the remote refuses, Smith shows what Git said. The button is there only if the repository has a remote. It goes to the remote Git is set up to push to, else `origin`.
- **Discard uncommitted** resets uncommitted changes in the session's worktree.

Once the branch is merged or pushed, **Merged into `<base>`** or **Pushed to `<remote>`** takes the place of the button. Smith reads this from your repository, so it also notices a merge or push you made in a terminal. When the branch gets new commits, the button comes back. Only the newest result in the chat has these buttons.

Links to other sites open in your default browser.

## 11. Command palette and terminals

| Shortcut | What it does |
|---|---|
| ⌘⇧P (Ctrl+Shift+P on Linux) | Command palette: commands, sessions and files on the branch |
| Ctrl+Shift+` | New terminal in the session's worktree |
| Ctrl+` | Show or hide the terminals |

Terminals keep running when you hide the panel or reload. Closing a tab or quitting Smith ends them. Select output and press **Send to team** to attach it to your next message.

![A terminal below the chat and the board](images/terminal.png)

## 12. Settings

![Settings: paths to the agent CLIs](images/settings.png)

- **Agent Binaries:** where the CLIs are.
- **App & Workspace:** Git path, default repository, port and notifications. A new port applies after a restart.

### Skills and tools of a session

The sliders icon opens them. Changes apply from each worker's next turn.

- **From your agent CLIs** is the list from the new-session dialog. Something you add to a CLI later starts switched on.
- **Install a third-party skill** takes a local folder, a `SKILL.md` path or URL, or a GitHub or GitLab folder. Importing runs no scripts.
- **Add third-party MCP server** takes a local command or an HTTP endpoint. For OAuth, press **Connect OAuth**, then **Authorize in browser**. A provider that wants a redirect address needs `http://127.0.0.1:4100/api/v1/mcp/oauth/callback`, with your port.
- Each one applies to all workers, or to those you pick.

Smith keeps its data in `~/.smith`. Files that hold credentials are readable only by you, and the API shows secrets masked.

## 13. Giving a team work from another agent

Claude Code, Codex or any other MCP client can hand a task to a Smith team. Connect it once, while Smith is running:

```bash
claude mcp add --transport http --scope user smith http://127.0.0.1:4100/mcp
codex mcp add smith --url http://127.0.0.1:4100/mcp
```

Keep the name `smith`: it stops Smith's own workers from starting further teams. Then ask in plain words:

> Have my "Reviewers" team in Smith review the last commit.

Each task is a session in the sidebar, where you can follow it and answer questions. The team starts from the last commit, so it does not see uncommitted changes. The result stays on the session's branch until it is merged.

| Tool | What it does |
|---|---|
| `teams_list`, `team_save` | List the saved teams, or save one. |
| `task_assign` | Give a task to a team. Returns a `taskId` at once. |
| `task_result` | State, summaries, answers, changed files and branch. |
| `task_send` | Answer a question or send a follow-up. |

More tools manage sessions, goals, skills and merges; `tools/list` describes them, and `http://127.0.0.1:4100/api/docs` documents the REST API. **The endpoint has no authentication:** any program on your machine can use it, with the same access as the app.

## 14. Good to know

- **Agents run without asking for permission.** Claude Code, OpenCode and Cursor CLI can run commands and change files anywhere your account can; Codex stays in its workspace sandbox. File scopes are checked when a card is handed in, not while the worker edits. Use Smith where that is acceptable.
- **Cost figures are estimates** by Claude Code, not charges. The other CLIs report none, so they add nothing to the total.
- **Cursor CLI** cannot be limited to some MCP servers and skills: its workers use all it has. OpenCode needs a current version.
- **Other machines** cannot reach Smith unless you set the `HOST` environment variable or put a reverse proxy in front of it. For a proxy, list the address you open in the browser in `~/.smith/config.json` and restart Smith:

  ```json
  { "app": { "allowedOrigins": ["https://smith.example.com"] } }
  ```

  Keep the file's other settings. Entries are exact: no wildcards or paths. Smith has no login, so whoever can reach the proxy can run commands on your machine; restrict who that is.
