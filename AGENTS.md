# Working on Smith

Smith is a desktop app in which a leaderless team of coding agents works on a goal through one shared board. It is a local Express/WebSocket server with a React UI, wrapped in a Tauri 2 shell. TypeScript, ESM, Node 22.

- How the code fits together: `docs/TECHNICAL_ARCHITECTURE.md`
- Why the board works the way it does, and its rules: `docs/designs/peer-board.md`

## Commands

| Command | Use |
|---|---|
| `npm run server` and `npm run dev` | Server on 4100 and UI on 5173, with reload |
| `npm run tauri:dev` | The desktop app, with both |
| `npm run build` | Type check, then build UI and server |
| `npm test` | Unit and integration tests |
| `npx vitest run tests/board.test.ts` | One test file |
| `npm run test:validation` | Checks the app against what the docs promise |
| `npm run test:validation -- git` | One validation file |
| `cargo check --manifest-path src-tauri/Cargo.toml` | Desktop shell |

**Before committing:** `npm run build` and `npm test`. Also run `npm run test:validation` after changing the board, scheduler, Git work, adapters or chat (CI does not run it), and `cargo check` after changing `src-tauri`.

## Testing

- Both suites open local ports. In a sandbox that blocks listeners they fail for that reason only.
- Tests store data in a temporary folder, never in the user's `~/.smith`. Anything else you start by hand needs `SMITH_STORAGE_DIR` set to a scratch folder.
- Use scripted workers (`scheduler.turnRunner`) and temporary Git repositories, as `tests/team.test.ts` does. Do not mock Git or the board.
- `tests/validation/live.validation.ts` runs real agents and can spend the user's subscription. It is skipped unless `SMITH_LIVE` is set; set it only when asked.
- `tsc` covers `src` only, so type errors in `tests` and `scripts` do not fail the build.
- To see the UI without agents: `npm run build && node --import tsx scripts/demo-server.ts`, on port 4199.

## Rules of the design

- **No lead agent.** The server enforces rules and wakes idle workers. It never assigns a card or edits the plan.
- **`board.ts` does no I/O** and takes its clock as a parameter. Git and storage belong in `board-tools.ts`, `worktree-manager.ts` and the stores.
- **Workers cannot change the spec.** Only the user can.
- **Never write to the user's CLI configuration.** Adapters pass everything per run, through flags, environment or temporary files.
- **Never touch the user's checkout**, except when they merge a session. Git commands that change something run only in a directory that is its own worktree root.
- **Spawn without a shell**, with argument arrays (`process-utils.ts`).
- **Nothing about a particular agent or version.** No model names, no CLI version checks, no code for old versions, no reading of error texts to guess a cause. Ask the CLI; if it does not answer, say so or let the user type it.
- **A failed CLI is a failed CLI.** Whether it was a usage limit, a login or an outage makes no difference to the scheduler: it lets the worker try again later and shows the user what the CLI said.
- **Secrets are masked** in API responses. The server binds to `127.0.0.1` and checks browser origins.

## Things that are easy to miss

- A new agent CLI needs more than an adapter: search for `HarnessId` and an existing name such as `opencode`.
- A new or changed REST route also belongs in `openapi.ts`, and in `smith-tools.ts` if MCP clients should have it.
- `node-pty` is native and cannot be bundled. `scripts/copy-native.mjs` copies it into `dist-server`.
- Adapters rely on things a CLI update can change: its flags, its output events, the handshakes that list models and tools (`model-discovery.ts`, `cli-tools.ts`), and Cursor's config files. See *Releasing*, step 1.
- The app version is read from `package.json` through `version.ts`. Do not hard-code it.
- Limits that stop loops are constants (`LIMITS` in `src/shared/board.ts`), not settings. Leave decisions about the work itself to the agents.
- UI colours each carry one meaning (`tailwind.config.js`). Reuse them; corners are at most 4 px.
- Code comments and validation tests cite sections of `peer-board.md` by number. Keep the numbers, or update the citations.
- `docs/images` is made by `scripts/screenshots.ts` from the demo server. Do not edit the images by hand.

## Conventions

- The product is called **Smith**. Never write "Smith ADE" or "Autonomous Agentic Development Environment" in the UI, docs or configuration.
- Commit messages follow Conventional Commits: `feat:`, `fix(ui):`, `chore:`.
- Update the docs in the same change. `README.md` says what Smith is, for people. `docs/USER_MANUAL.md` says how to use it. This file is for agents; it is loaded in every session, so keep it short.

## Releasing

When asked to tag or release `X.Y.Z`, first confirm the agent CLIs, then update **every** version reference before creating the tag:

1. Run `npm run test:validation -- cli`. It checks the installed CLIs: that they accept the flags Smith passes, still list their models and tools, and (except Cursor) work a turn with a scripted model. It costs nothing. Tell the user the version of each CLI, whether it is the newest, and which were skipped because they are not installed. Turns with a real model, and Cursor's output and config files, are only checked by `SMITH_LIVE`, which spends usage: ask the user whether to run it. Do not release with a failure here.
2. `npm version X.Y.Z --no-git-tag-version` updates `package.json` and `package-lock.json`.
3. Set the version in `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json` and `Casks/smith.rb`.
4. `cargo check --manifest-path src-tauri/Cargo.toml` updates `src-tauri/Cargo.lock`.
5. Run `npm run build` and `npm test`.
6. Commit those six files and push, then tag:

```bash
git commit -m "chore: release vX.Y.Z"
git push origin main
git tag vX.Y.Z -m "Release vX.Y.Z"
git push origin vX.Y.Z
```

The tag starts `release.yml`, which builds the installers, commits the new checksums to `Casks/smith.rb` on `main`, and publishes the GitHub release. The cask step ignores a failed push, so check that its commit arrived, then pull.
