# Design: the peer board

How a team of coding agents works on one goal without a leader. This describes what is built. Code comments and validation tests cite its section numbers, so keep them.

## 1. Summary

Three parts:

1. **The board:** a persisted, versioned kanban. It is the only state the agents share.
2. **Board tools:** an MCP server through which agents read and change the board.
3. **The scheduler:** a loop that wakes idle agents when there is something for them to look at. It never decides who does what.

## 2. Goals and non-goals

Goals:

- Agents pull work; nothing assigns it to them.
- Any agent can change the plan, with a recorded reason.
- The plan adapts when a card fails, is blocked or is rejected in review.
- Agents work at the same time without overwriting each other.
- Work stops and asks the user when the team is stuck, instead of looping.

Non-goals: a lead agent, voting, long-lived agent processes, and memory across sessions.

## 3. Concepts

| Term | Meaning |
|---|---|
| Card | One unit of work, with an owner, a state, a file scope and acceptance criteria. |
| Thread | The notes on a card. |
| Peer | One worker, for example `claude-1`. All peers have the same rights. |
| Harness | The agent CLI a peer runs on. |
| Tier | How capable a peer's model is, from 1 to 3. |
| Turn | One run of a peer's CLI, with one reason for waking. |
| Bounce | A card's return to the board without being finished. |

## 4. The board

### 4.1 Cards

The types are in `src/shared/board.ts`. Kinds: `plan` (break the goal into cards), `work`, `review`, `verify` and `merge-conflict`.

### 4.2 States

```mermaid
stateDiagram-v2
    [*] --> ready
    [*] --> blocked: dependencies open
    blocked --> ready: unblocked
    ready --> claimed: claim
    claimed --> in_review: submit
    claimed --> ready: release, turn failed, no progress
    claimed --> blocked: block
    in_review --> done: passed and merged
    in_review --> ready: rejected
    ready --> needs_user: nobody can take it
    claimed --> needs_user: question, bounce limit, or turn cancelled
    needs_user --> ready: user answers
    ready --> cancelled: cancel
    blocked --> cancelled: cancel
```

### 4.3 Versions and log

`version` counts every accepted change. `planVersion` counts only changes to the plan: cards created, split, edited, cancelled or blocked. Tools that edit the plan must send the `planVersion` they read, and a stale one is refused. With a single number, a teammate's note would make every other plan edit stale.

Every accepted change is logged with who, what and why.

### 4.4 Storage

One JSON file per session, replaced atomically, and an append-only log beside it. A restart does not lose the plan.

## 5. Rules

The server enforces these on every change. They are all the coordination there is.

1. **Claim.** A card can be claimed when it is ready, its dependencies are done, the peer holds no other card, and its tier is high enough. The first claim wins.
2. **Ownership.** Only the owner can submit, release or block a claimed card.
3. **Editing.** Anyone can edit or cancel a card without an owner. A change to someone else's card is a proposal, which the owner answers. If the owner is gone, any peer can.
4. **Scope.** The file scopes of two claimed cards must not overlap.
5. **Scope on submit.** Changes outside the card's scope are refused. The peer undoes them or asks for a wider scope.
6. **Review by someone else.** Never by the card's author, and preferably by a peer of at least the author's tier (section 10).
7. **Delegation.** `card_delegate` is an offer: the card is reserved for the named peer for ten minutes, then free to all. It cannot go back to someone who already passed it on.
8. **Nobody sits on a card.** It returns when its holder fails, makes no progress, cannot run or leaves the team. Time alone never takes it away, so a pause or a restart costs nothing.
9. **Acceptance is required** for every card.
10. **The spec is read-only.** A peer that thinks it is wrong uses `ask_user`.
11. **No second attempt while others are free.** A peer cannot take back a card it failed while another could take it.

A blocked card must name an open card it waits for, so that something will unblock it.

## 6. Board tools

`BOARD_TOOLS` in `src/server/board-tools.ts` is the list:

- **Read:** `board_read`
- **Read the chat:** `conversation_tail`, `conversation_grep`, `conversation_read`
- **Work on a card:** `card_claim`, `card_note`, `card_submit`, `card_release`, `card_block`
- **Change the plan:** `card_create`, `card_split`, `card_edit`, `card_cancel`, `card_delegate`, `proposal_answer`
- **Review:** `review_verdict`
- **Ask:** `ask_user`
- **Plan mode:** `plan_write`

Each turn has its own token, so a peer cannot act as another.

## 7. The scheduler

On every board change, turn end and timer tick:

1. Return the cards of peers that cannot run, and let removed peers rejoin when it is time.
2. Give a turn to each idle peer the user has written to.
3. Wake each other idle peer, in rotating order, for the first of: a proposal to answer, a claimed card to continue, a card it may claim.
4. If nothing moves: create the verify card when all cards are finished; otherwise ask the user, wait or pause, with the reason.

Peers idle at the same time are pointed at different cards, but may claim another. A peer that was twice shown an unchanged card and left it is not woken for it again. When every available peer has left a card, the user is asked.

**A turn's prompt** holds the goal, the path of the spec, the reason for waking, one line per card, the full thread of the card in hand, and the rules. It grows with the number of cards, not with the discussion. A turn remembers nothing of earlier ones, so whatever matters must be written on a card: the board is the team's memory.

**The chat is one room.** Every peer can read all of it, whoever a message was addressed to. The prompt carries the last 20 messages, newest first, within 30,000 characters for a turn that answers the user and 12,000 for one that works on a card, where the board's own notices are left out. What does not fit is named with its id, and the peer gets it with the conversation tools. The recent part is in the prompt because a peer looks up only what it knows to be missing. A reviewer is given only its own exchanges with the user, to keep a fresh view, but may look up the rest. The chat is background: the goal, the spec and the cards decide. Peers cannot post in it on their own, only answer the user, or they would keep each other talking.

Two turns in a row without a board tool call count as a failure.

**The user can cancel a turn.** Its card goes to the user, not back to the board, where an idle peer would take it up again at once in the same way. It keeps its branch and does not bounce, and the answer reaches the next holder on the thread. A turn that was only shown a card puts that card to the user too. Cancelling an answer to the user leaves the peer's card with it. The peer stays on the team.

### 7.1 A CLI that fails

A CLI fails for many reasons: a usage limit, a missing login, an outage, a wrong model name. Smith does not try to tell them apart, since that would mean reading texts that change. It goes by what it can see:

- **It failed before the worker reached the board.** The worker steps away, together with idle ones on the same CLI and model. Its card returns without counting as a bounce, and keeps its branch. It tries again after a minute, then after twice as long each time, up to 30 minutes. The first turn that reaches the board ends this.
- **It failed later in the turn.** The card returns and counts as a bounce, since the card itself may be the cause. If the CLI is still failing, the next turn is the case above.

The user is told once when a worker steps away, with what the CLI said, and once when it works again. **Re-check** in the top bar makes every worker try at once.

- If no other peer can review, work is merged without a review and the chat says so. In Thorough mode it waits for a reviewer or for the user.
- If every peer is away, the goal waits and goes on by itself.

Peers whose CLI is not installed or does not start are skipped until the CLIs are re-checked.

### 7.2 Tiers

They matter only in a team of mixed models. Every worker starts at tier 2 and the user sets the others; Smith does not guess from a model's name. A card can set `minTier`. The board raises it when a card has bounced repeatedly at one tier and a higher one exists. A card no peer is good enough for goes to the user. For reviews, tiers are a preference (section 10).

## 8. Changing the plan

Replanning is not a special mode. It follows from the ordinary tools and four triggers:

| Trigger | What the board does |
|---|---|
| A turn fails | The card returns, with the failure on its thread. |
| A review is rejected | The card returns with the findings. |
| A merge conflicts | A `merge-conflict` card is created. |
| A peer finds the plan wrong | Nothing, until the peer changes it. |

Example: `claude-2` works on "route guards" and finds a field missing in the finished "token types". It creates a card for the field and blocks its own card on it. Another peer adds the field, and the guards card is unblocked by itself.

## 9. Worktrees and merging

- A session has a worktree and a branch: a new one, `smith/<session>`, or an existing one the user wants to continue on. Finished cards then go straight to that.
- Claiming a card creates `smith/<session>--<card id>` in a worktree of its own. (Git cannot hold a branch under another branch's name, hence the dashes.)
- On an existing branch, `<session>` is the name of the session's worktree, which is unique. The branch may see several sessions, and none may pick up what another left behind.
- A session never adopts a worktree that is there already for an existing branch, because deleting the session removes its worktree.
- A card that was worked on before first gets the session branch merged in.
- A finished card is merged into the session branch. If that conflicts, the merge is undone and becomes a card.
- Only the user merges the session into the base branch, or pushes its branch. The main branch cannot be continued on, so nothing reaches it any other way.

## 10. Review and verification

**Modes.** Fast reviews nothing, Thorough everything. Normal reviews a card if its diff is over 150 lines or 5 files, it has bounced, or the spec or its author asked. These are facts, so no agent has to judge what is complex.

**Reviewers** start without history and get the card and the diff: a fresh view.

A review is kept for peers of at least the author's tier while one of them is free, for up to five minutes. After that, or if none is free, any peer but the author may take it. This is not a hard rule, because the strongest worker's cards would then often have no reviewer, and a weaker peer's fresh view is better than none.

**Verification** runs in every review mode. When all cards are finished, one peer runs the spec's verify commands, or the project's own if the spec names none, and reports the exit codes. If it fails, that peer creates cards for what is wrong. A goal without a single finished work card is paused, not verified.

### 10.1 Goal mode

For an outcome that may take several attempts. The user gives commands that succeed once it is reached, files that may not change, and limits.

- **The server runs the checks.** A peer that reports on its own work ends the loop when it believes it is done. The exit code decides, so there is no verify card.
- **Rounds.** The checks run once before any work, then after every round. When they fail, the board opens one `plan` card with the output and what earlier rounds tried. Whoever claims it decides what comes next. Peers have no memory, so without that list a round would repeat an earlier one.
- **What is checked** is the commit on the session branch, in a scratch checkout no peer works in.
- **Protected files.** `card_submit` refuses a card that changes one. A peer can also write into the session worktree directly, so before each check the server compares the protected files with the last commit it accepted, and pauses if they differ.
- **What cannot be prevented.** A check runs code from the repository. Unless the user protects everything it depends on, a peer can make it pass without reaching the goal. The prompt forbids it and reviewers are told to reject it.
- **Checks that pass before any work** say nothing about the goal, so nothing is started.
- **It stops to ask** when the rounds or the time are used up, or when a round left the same commit, which would only fail again. These limits are the user's, since they decide what a goal may cost.

## 11. Limits

| Limit | Value | When reached |
|---|---|---|
| Cards per peer | 1 | Claim refused |
| Silence during a turn | 30 minutes | Turn fails |
| Bounces per card | 3 | User is asked |
| Delegations per card | 2 | Refused |
| Plan edits per goal, after the first plan | 40 | Goal pauses |
| Rounds and time of a goal in Goal mode | set by the user; 10 and 2 hours | Goal pauses |
| One check in Goal mode | 30 minutes | Check fails |
| Turns in a row without a file change | 3 | Card returns |
| Wait of a review for a peer of the author's tier or above | 5 minutes | Any other peer may take it |
| Wait of a ready card while peers are idle | 30 minutes | User is asked |
| Summary; other texts of a peer | 600; 2,000 characters | Refused, so the peer shortens it |

These are guards against loops, which an agent cannot notice from inside one, so all but those of Goal mode are fixed in the code (`LIMITS` in `src/shared/board.ts`, and `scheduler.ts`). Whatever needs judgement about the work is left to the peers: how long a turn takes, how many turns a goal needs, how large the first plan is. Failing to reach the model, over and over, is not a sign of life.

Only the size from which Normal mode reviews a card can be changed, per session through the API. An author can ask for a review but not avoid one.

## 12. Starting from a spec

A spec can end with a task list, a `smith-tasks` JSON block; each task becomes a card. Without one, the board starts with a single `plan` card, and whoever claims it creates the rest. A list that cannot be read stops the goal from starting, and the chat says why.

A spec named by path stays in the repository. A goal typed in the chat is saved under `~/.smith/specs`.

## 13. Plan mode

The spec can also be written in conversation with the user.

- **Who.** Every peer of the highest tier that can run.
- **One at a time.** Peers that answer in parallel ask the user the same thing several times.
- **One draft.** `plan_write` replaces it and carries the questions for the user, so they arrive as one list.
- **When it is the user's turn.** Once each planner has seen the current draft. A planner speaks again only if the draft changed, and at most twice in all per user message.
- **A finished draft changes only for a reason.** `plan_write` then needs an `objection`. Otherwise planners polish each other's words.
- **Only the user starts the work.** Until then there are no cards.

## 14. Alternatives considered

- **A lead agent.** Easier to make reliable, but it is not the product: the point is that the team organises itself.
- **Voting on changes.** It costs a turn per voter, and models asked to vote mostly agree.
- **Long-lived agent processes.** They would re-read less, but need crash recovery and a different integration per CLI, and make private context a second source of truth.
- **One shared worktree with file locks.** An agent can write any file regardless of locks, and without a branch per card there is no diff to check.

## 15. Risks and what is unproven

- **Thrash.** A team can spend its turns rearranging the plan. The limits bound the damage; they do not make it good at planning.
- **Weak reviews.** A peer may pass a card without reading closely. That is why verification runs real commands.
- **A limit reached in the middle of a card** counts as one bounce of that card, since Smith cannot tell it from a crash.
- **Few runs with real agents.** Most tests use scripted peers. The architecture doc lists what has run with each CLI.
