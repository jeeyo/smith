import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.ts';
import { BoardError, parseSpecTasks } from './board.ts';
import { readTerms } from './checks.ts';
import { boardStore } from './board-store.ts';
import { sessionStore } from './session-store.ts';
import { sessionChat } from './session-chat.ts';
import { scheduler } from './scheduler.ts';
import { groupTags, isGroupTag, taggedPeers, unknownTag } from '../shared/mentions.ts';
import { worktreeManager } from './worktree-manager.ts';
import { isHarness } from './adapters/index.ts';
import { BoardLogEntry, DEFAULT_TIER, GoalTerms, HarnessId, SpecTasks, Tier } from '../shared/board.ts';
import { planners } from './brainstorm.ts';
import { ChatFile, ChatMode, GoalChatMessage, ReviewComment, Session } from '../shared/types.ts';

/**
 * The seam between the user and the team: turning what the user types into a goal, a card or
 * an answer, and reporting back in the chat what the board decides.
 */

const specsDir = path.join(config.storageDir, 'specs');

/** Puts the session's configured workers on its board. */
export function syncPeers(session: Session) {
  const board = boardStore.get(session.id);
  board.setPeers(
    Object.entries(session.agents)
      .filter(([, a]) => isHarness(a.config.agentId))
      .map(([id, a]) => ({
        id,
        harness: a.config.agentId as HarnessId,
        model: a.config.model,
        tier: (a.config.tier || 2) as Tier
      }))
  );
  if (board.data.reviewMode !== session.reviewMode) board.setReviewMode(session.reviewMode);
}

/** If the text names a spec file inside the repository, returns its path. */
function specFileFromInput(session: Session, text: string): string | null {
  const candidate = text.trim();
  if (!/\.(md|markdown|txt)$/i.test(candidate) || candidate.includes('\n')) return null;
  for (const root of [session.worktree.path, session.repoPath]) {
    const full = path.resolve(root, candidate);
    const rel = path.relative(root, full);
    if (!rel.startsWith('..') && !path.isAbsolute(rel) && fs.existsSync(full) && fs.statSync(full).isFile()) {
      return full;
    }
  }
  return null;
}

/**
 * Starts a goal from an approved spec. The spec is either a file in the repository named by
 * the user, or the user's own words saved as the spec. A `smith-tasks` block at its end
 * becomes the first cards; without one the team is asked to break the goal down itself.
 */
export function startGoal(session: Session, input: string, terms?: Required<GoalTerms>): GoalChatMessage {
  const board = boardStore.get(session.id);
  syncPeers(session);

  let specPath = specFileFromInput(session, input);
  let specText: string;
  let goalText: string;

  if (specPath) {
    specText = fs.readFileSync(specPath, 'utf-8');
    const heading = specText.match(/^#\s+(.+)$/m);
    goalText = heading ? heading[1].trim() : path.basename(specPath);
  } else {
    fs.mkdirSync(specsDir, { recursive: true });
    specPath = path.join(specsDir, `${session.id}.md`);
    specText = input.trim();
    // A whole plan is known by its title; a request is its own.
    goalText = (specText.includes('\n') && specText.match(/^#\s+(.+)$/m)?.[1].trim()) || specText;
    fs.writeFileSync(specPath, `${specText}\n`, 'utf-8');
  }

  let tasks: SpecTasks | null = null;
  try {
    // In Goal mode each round is planned from what the checks say.
    if (!terms) tasks = parseSpecTasks(specText);
  } catch (err: any) {
    // Starting anyway would spend turns on planning what the user has already planned.
    return sessionChat.post(session.id, {
      sender: 'board',
      kind: 'error',
      content: `The goal was not started, because the task list in the spec cannot be used: ${err.message}\n\nFix the \`smith-tasks\` block and send the goal again.`
    });
  }
  board.startGoal(goalText, specPath, tasks, terms);

  session.macroGoal = goalText;
  session.specPath = specPath;
  sessionStore.save(session);
  scheduler.poke(session.id);

  const peers = board.activePeers();
  return sessionChat.post(session.id, {
    sender: 'board',
    kind: 'info',
    content: terms
      ? `Goal started. Smith runs your ${terms.checks.length === 1 ? 'check' : `${terms.checks.length} checks`} now, and again after each round, for up to ${terms.rounds} rounds or ${terms.minutes} minutes. ${peers.length} worker(s) on the team.`
      : tasks
      ? `Goal started with ${tasks.tasks.length} card(s) from the spec. ${peers.length} worker(s) on the team.${tasks.problems?.length ? `\n\nThe spec needs a look:\n${tasks.problems.map(p => `- ${p}`).join('\n')}` : ''}`
      : `Goal started. The spec has no task list, so the team will break it into cards first. ${peers.length} worker(s) on the team.`
  });
}

const APPROVAL = /^(?:(?:ok|okay|yes|great|perfect|looks good|lgtm)[,.!]?\s+)?(?:start|go|go ahead|implement(?: it)?|start implementing|build it|approved?|let'?s go)[.!]?$/i;

/** Takes what the user says to the planners, starting plan mode if needed. */
function discussPlan(session: Session, file?: ChatFile): GoalChatMessage {
  syncPeers(session);
  const board = scheduler.board(session.id);
  const first = !board.data.brainstorm;
  board.discuss(file?.text.trim() || undefined);
  scheduler.poke(session.id);
  const team = planners(board);
  if (team.length === 0) {
    return sessionChat.post(session.id, { sender: 'board', kind: 'error', content: 'No worker can take part right now. Check their login, then press Re-check in the top bar; the discussion goes on from there.' });
  }
  const names = team.map(p => `@${p.id}`).join(', ');
  return first
    ? sessionChat.post(session.id, { sender: 'board', kind: 'info', content: `Planning with ${names}. Nothing is built until you approve the plan.` })
    : sessionChat.history(session.id).at(-1)!;
}

/** The user approves the draft: it becomes the spec, and the whole team starts on it. */
export function approvePlan(session: Session): GoalChatMessage {
  const board = boardStore.get(session.id);
  const plan = board.data.brainstorm?.plan;
  if (!plan) throw new BoardError('bad_state', 'There is no plan to start yet.');
  const message = startGoal(session, plan.text);
  // A draft of the user's own may hold a task list that cannot be used; planning then goes on.
  if (board.data.goal.status === 'running') board.endPlanning();
  return message;
}

export function stopPlanning(session: Session): GoalChatMessage {
  const board = boardStore.get(session.id);
  if (!board.data.brainstorm) throw new BoardError('bad_state', 'No plan is being worked out now.');
  board.endPlanning();
  return sessionChat.post(session.id, { sender: 'board', kind: 'info', content: 'Planning stopped. Nothing was built.' });
}

/**
 * Gives the user's remarks on a diff to the team as one card. They do not go the way of typed
 * messages: quoted code may hold an @, and with a question open they would be taken for its answer.
 */
export function reviewChanges(session: Session, comments: ReviewComment[]): GoalChatMessage {
  const board = boardStore.get(session.id);
  if (Object.keys(session.agents).length === 0) throw new BoardError('bad_state', 'This session has no workers.');
  if (board.data.brainstorm) throw new BoardError('bad_state', 'A plan is being worked out. Start or stop it first.');
  const place = (c: ReviewComment) => `${c.file}:${c.line}${c.removed ? ' (removed line)' : ''}`;
  const count = `${comments.length} comment${comments.length === 1 ? '' : 's'} on the changes`;
  sessionChat.post(session.id, {
    sender: 'user',
    kind: 'goal',
    content: `**${count}**\n\n${comments.map(c => `- \`${place(c)}\`: ${c.text.replace(/\s*\n\s*/g, ' ')}`).join('\n')}`
  });
  const card = {
    title: `Address ${count}`,
    description: `The user read the diff and wrote:\n\n${comments.map(c => `${place(c)}\nThe line: ${c.code.trim()}\nComment: ${c.text}`).join('\n\n')}`,
    acceptance: comments.map(c => `${place(c)}: ${c.text}`),
    fileScope: ['*']
  };
  const { status } = board.data.goal;
  if (status === 'idle' || status === 'completed') {
    // Backticks in quoted code would end the block early.
    const block = JSON.stringify({ tasks: [card] }, null, 2).replace(/`/g, '\\u0060');
    return startGoal(session, `# ${card.title}\n\n\`\`\`smith-tasks\n${block}\n\`\`\``);
  }
  // Work that is not merged yet is not on the branch a new card starts from.
  const open = comments.map(c => board.data.cards[c.cardId || '']).filter(c => c && !['done', 'cancelled'].includes(c.state));
  const created = board.createByUser({ ...card, dependsOn: Array.from(new Set(open.map(c => c.id))) });
  if (status === 'paused') board.resume();
  scheduler.poke(session.id);
  return sessionChat.post(session.id, { sender: 'board', kind: 'info', cardId: created.id, content: `Added ${created.id} for the team${open.length > 0 ? `, to start once ${open.map(c => c.id).join(', ')} is in` : ''}.` });
}

/** Passes a message to the workers it tags. Each answers in the chat in a turn of its own. */
function messageWorkers(session: Session, text: string, to: string[]): GoalChatMessage {
  const message = sessionChat.post(session.id, { sender: 'user', kind: 'message', content: text, to });
  const busy = scheduler.runningTurns(session.id).filter(t => to.includes(t.peer));
  if (busy.length > 0) {
    sessionChat.post(session.id, {
      sender: 'board',
      kind: 'info',
      content: `${busy.map(t => `@${t.peer} is ${t.cardId ? `working on ${t.cardId}` : 'answering you'}`).join(' and ')}, and will read this when that turn ends.`
    });
  }
  scheduler.poke(session.id);
  return message;
}

/** The text of a goal that came with a file: the file is the goal, and what was typed adds to it. */
const withFile = (typed: string, file?: ChatFile) => (file ? [file.text.trim(), typed && `## Also\n\n${typed}`].filter(Boolean).join('\n\n') : typed);

/** Starts a goal in Goal mode: the team works in rounds until the user's checks pass. */
function pursueGoal(session: Session, input: string, file: ChatFile | undefined, until: unknown): GoalChatMessage {
  const terms = readTerms(until);
  const { data } = boardStore.get(session.id);
  if (Object.keys(session.agents).length === 0) throw new BoardError('bad_state', 'This session has no workers.');
  if (data.brainstorm) throw new BoardError('bad_state', 'A plan is being worked out. Start or stop it first.');
  if (data.goal.status === 'running' || data.goal.status === 'paused') throw new BoardError('bad_state', 'The team is still on another goal. Start this one when that is finished.');
  const text = withFile(input.trim(), file);
  const protect = terms.protect.length > 0 ? `\n\nProtected: ${terms.protect.map(p => `\`${p}\``).join(', ')}` : '';
  sessionChat.post(session.id, { sender: 'user', kind: 'goal', content: `${text}\n\nDone when these succeed:\n${terms.checks.map(c => `- \`${c}\``).join('\n')}${protect}` });
  return startGoal(session, text, terms);
}

/** Ends a paused goal of Goal mode with what is finished. */
export function stopGoal(session: Session) {
  boardStore.get(session.id).stopGoal();
}

/**
 * Routes what the user typed in the session chat:
 * a message that tags workers goes to them, and a question that tags nobody to one of the strongest;
 * in plan mode it goes to the planners; a first message starts a goal; "resume" resumes a paused one; with one question open it is
 * the answer; otherwise it becomes a new card for the team.
 */
export function handleUserInput(session: Session, input: string, mode: ChatMode = 'build', file?: ChatFile, until?: unknown): GoalChatMessage {
  if (mode === 'goal') return pursueGoal(session, input, file, until);
  if (until !== undefined) throw new BoardError('invalid', '`until` goes with mode "goal".');
  const typed = input.trim();
  /** For readers who get the message and not the file. */
  const text = file ? `${typed}\n\nAttached file ${file.name}:\n\n${file.text}`.trim() : typed;
  const board = boardStore.get(session.id);
  const workers = Object.entries(session.agents).map(([id, a]) => ({ id, tier: a.config.tier || DEFAULT_TIER }));
  // "c4: …" answers a card, whoever the answer mentions.
  const answersCard = /^(c\d+)\s*[:\-]/i.test(text) && board.data.cards[text.match(/^c\d+/i)![0].toLowerCase()]?.state === 'needs_user';
  // Only what was typed tags anybody; a file may hold any text.
  const to = answersCard ? [] : taggedPeers(typed, workers);
  if (to.length > 0) return messageWorkers(session, text, to);

  const isBusy = (id: string) => scheduler.runningTurns(session.id).some(t => t.peer === id);
  const asked = sessionChat.post(session.id, { sender: 'user', kind: mode === 'build' ? 'goal' : 'message', content: text });

  const planning = !!board.data.brainstorm;
  const nobody = answersCard ? undefined : unknownTag(typed, workers);
  if (nobody && workers.length > 0) {
    return sessionChat.post(session.id, {
      sender: 'board',
      kind: 'error',
      content: `${isGroupTag(nobody) ? `No worker here is in @${nobody}` : `No worker here is called @${nobody}`}. The team is ${workers.map(w => `@${w.id}`).join(', ')}; ${groupTags(workers).map(g => `@${g.tag}`).join(', ')}, in capitals, reach several at once. If this was a request for the whole team, start it with another word.`
    });
  }

  if (Object.keys(session.agents).length === 0) {
    return sessionChat.post(session.id, { sender: 'board', kind: 'error', content: 'This session has no workers. Add at least one worker to start a goal.' });
  }

  if (mode === 'ask') {
    const team = scheduler.board(session.id);
    if (Object.keys(team.data.peers).length === 0) syncPeers(session);
    const free = planners(team).sort((a, b) => Number(isBusy(a.id)) - Number(isBusy(b.id)))[0];
    if (!free) return sessionChat.post(session.id, { sender: 'board', kind: 'error', content: 'No worker can answer right now. Check their login, then press Re-check in the top bar.' });
    sessionChat.address(session.id, asked.id, [free.id]);
    scheduler.poke(session.id);
    return asked;
  }

  if (planning && !file && board.data.brainstorm?.plan && APPROVAL.test(typed)) return approvePlan(session);
  if (planning || mode === 'plan') return discussPlan(session, file);

  const status = board.data.goal.status;
  if (status === 'idle' || status === 'completed') {
    return startGoal(session, withFile(typed, file));
  }

  if (status === 'paused' && /^(resume|continue|go on|carry on|proceed)[.!]?$/i.test(text)) {
    board.resume();
    scheduler.poke(session.id);
    return sessionChat.post(session.id, { sender: 'board', kind: 'info', content: 'Resumed.' });
  }

  const waiting = board.cards().filter(c => c.state === 'needs_user');
  const named = text.match(/^(c\d+)\s*[:\-]\s*([\s\S]+)$/i);
  const target = named ? waiting.find(c => c.id === named[1].toLowerCase()) : waiting.length === 1 ? waiting[0] : undefined;
  if (target) {
    board.answerUser(target.id, named ? named[2] : text);
    scheduler.poke(session.id);
    return sessionChat.post(session.id, { sender: 'board', kind: 'info', cardId: target.id, content: `Passed your answer to the team on ${target.id}.` });
  }
  if (waiting.length > 1) {
    return sessionChat.post(session.id, {
      sender: 'board',
      kind: 'info',
      content: `${waiting.length} cards are waiting for you (${waiting.map(c => c.id).join(', ')}). Answer each on its card, or start your message with the card id, for example "${waiting[0].id}: …".`
    });
  }

  const card = board.createByUser({
    title: text.length > 70 ? `${text.slice(0, 67)}…` : text,
    description: text,
    acceptance: ["The user's request is carried out"],
    fileScope: ['*']
  });
  if (status === 'paused') board.resume();
  scheduler.poke(session.id);
  return sessionChat.post(session.id, { sender: 'board', kind: 'info', cardId: card.id, content: `Added to the board as ${card.id}. The team will pick it up.` });
}

export function answerCard(session: Session, cardId: string, answer: string): GoalChatMessage {
  const board = boardStore.get(session.id);
  board.answerUser(cardId, answer);
  sessionChat.post(session.id, { sender: 'user', kind: 'answer', cardId, content: answer.trim() });
  scheduler.poke(session.id);
  return sessionChat.post(session.id, { sender: 'board', kind: 'info', cardId, content: `Passed your answer to the team on ${cardId}.` });
}

/** Turns the board changes the user needs to know about into chat messages. */
async function announce(sessionId: string, entry: BoardLogEntry) {
  const session = sessionStore.get(sessionId);
  if (!session) return;
  const board = boardStore.get(sessionId);

  // Any card that has just started waiting for the user is put to them, however it got there
  // (a peer asked, it bounced too often, or nobody on the team may take it).
  const history = sessionChat.history(sessionId);
  for (const card of board.cards()) {
    if (card.state !== 'needs_user') continue;
    const question = [...card.thread].reverse().find(n => n.kind === 'question');
    const content = `**${card.title}** (${card.id}) needs you${question && question.author !== 'board' ? `, asked by @${question.author}` : ''}:\n\n${question?.text || 'How should the team proceed?'}`;
    if (history.some(m => m.kind === 'question' && m.cardId === card.id && m.content === content)) continue;
    sessionChat.post(sessionId, { sender: 'board', kind: 'question', cardId: card.id, content });
  }

  switch (entry.action) {
    case 'goal_paused':
      sessionChat.post(sessionId, { sender: 'board', kind: 'paused', content: `Paused. ${entry.reason || ''}` });
      break;
    case 'goal_waiting':
      // An open question has been put to the user already.
      sessionChat.post(sessionId, { sender: 'board', kind: board.cards().some(c => c.state === 'needs_user') ? 'info' : 'waiting', content: entry.reason || 'Waiting.' });
      break;
    case 'peers_removed': {
      // With nobody left, the goal's waiting reason says it.
      if (board.workingPeers().length === 0) break;
      const names = (entry.detail || '').split(', ').map(p => `@${p}`).join(', ');
      sessionChat.post(sessionId, {
        sender: 'board',
        kind: 'info',
        content: `${names} stepped away. ${entry.reason}\n\nThe others carry on. Smith keeps trying by itself; if it needs something from you, such as a login, press Re-check in the top bar afterwards.`
      });
      break;
    }
    case 'review_waived':
      sessionChat.post(sessionId, { sender: 'board', kind: 'info', cardId: entry.cardId, content: `${entry.cardId} goes in without a review${entry.actor === 'user' ? ', as you chose' : ': no worker other than its author can run right now'}. The final verification still runs.` });
      break;
    case 'peer_rejoined':
      sessionChat.post(sessionId, { sender: 'board', kind: 'info', content: `@${entry.detail} is working again.` });
      break;
    case 'goal_completed': {
      let diffSummary;
      try {
        diffSummary = await worktreeManager.getDiffSummary(session.worktree.path, session.worktree.branch, session.worktree.baseBranch);
      } catch {}
      const done = board.cards().filter(c => c.state === 'done' && c.kind === 'work').length;
      sessionChat.post(sessionId, {
        sender: 'board',
        kind: 'completed',
        cardId: entry.cardId,
        content: board.data.goal.pursuit ? entry.detail || '' : `Goal verified and complete: ${done} work card(s) merged into \`${session.worktree.branch}\`.\n\n${entry.detail || ''}`,
        diffSummary
      });
      break;
    }
    case 'round_checked':
      sessionChat.post(sessionId, { sender: 'board', kind: 'info', content: entry.detail || '' });
      break;
    case 'verify_failed':
      sessionChat.post(sessionId, { sender: 'board', kind: 'info', cardId: entry.cardId, content: `Verification failed: ${entry.detail || ''}\n\nThe team is working on it.` });
      break;
  }
}

let wired = false;
/** Connects board changes to the chat. Called once at startup. */
export function startTeamAnnouncements() {
  if (wired) return;
  wired = true;
  boardStore.on('changed', ({ sessionId, entry }) => {
    announce(sessionId, entry).catch(err => console.error('[team] announce failed:', err));
  });
}

export { BoardError };
