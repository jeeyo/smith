<p align="center"><img src="docs/images/logo.png" alt="Smith" width="112" /></p>

<h1 align="center">Smith</h1>

<p align="center">

[![CI](https://github.com/jeeyo/smith/actions/workflows/ci.yml/badge.svg)](https://github.com/jeeyo/smith/actions/workflows/ci.yml)
[![Release](https://github.com/jeeyo/smith/actions/workflows/release.yml/badge.svg)](https://github.com/jeeyo/smith/actions/workflows/release.yml)
[![License: Apache 2.0](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](LICENSE)

</p>

Smith is a desktop app in which a team of coding agents works on your goal together. The agents are the CLIs you already use (**Claude Code**, **Codex**, **OpenCode**, **Cursor CLI**), running on your existing logins.

Nobody leads the team. The agents plan on one shared board, claim cards, review each other's work, and change the plan when something does not go as expected. You watch the board, answer their questions, and merge the result.

![The chat beside the shared board, with work in progress and a question for the user](docs/images/board.png)

## What it does

- **Plan, build or ask.** Think a goal through with your strongest agents, have the team build it, or just get an answer.
- **Keeps going until it is done.** Give a goal and the commands that prove it, and the team works in rounds until they pass. Smith runs them, not the agents.
- **Keeps your checkout safe.** The team works in separate Git worktrees. Nothing reaches your branches until you merge, unless you ask it to continue on one.
- **Checks its own work.** Agents review each other's cards, and every finished goal is verified with your project's own commands.
- **Asks when it matters.** Questions come to you in the chat, with a desktop notification.
- **Shows what changed.** Read the diff of a turn or the whole branch, and comment on lines to send them back to the team.
- **Copes with usage limits and outages.** An agent whose CLI stops working steps away and tries again later; the others carry on.
- **Works for your other agents.** Any MCP client can give a task to a Smith team and collect the result.

## Install

On macOS, with [Homebrew](https://brew.sh):

```bash
brew tap jeeyo/smith https://github.com/jeeyo/smith
brew trust --tap jeeyo/smith
brew install --cask smith
```

Smith is not signed with an Apple Developer ID yet, so macOS may ask you to confirm opening it. Linux packages (`.AppImage`, `.deb`) are on the [releases page](https://github.com/jeeyo/smith/releases).

You also need at least one of the agent CLIs, installed and logged in.

## Get started

1. Open Smith and choose **New Session**.
2. Pick a Git repository and the agents for the team.
3. Say what you want.

The [user manual](docs/USER_MANUAL.md) covers the rest.

## Run from source

You need Node.js 22 or later, Git, and Rust for the desktop app.

```bash
git clone https://github.com/jeeyo/smith.git
cd smith
npm install
npm run tauri:dev
```

To look around without running any agent, start the demo and open `http://localhost:4199`:

```bash
npm run build && node --import tsx scripts/demo-server.ts
```

Working on Smith itself? See [AGENTS.md](AGENTS.md) for commands and conventions, the [architecture](docs/TECHNICAL_ARCHITECTURE.md), and the [design of the board](docs/designs/peer-board.md).

## License

Apache License 2.0. See [LICENSE](LICENSE).
