import { boardStore } from './board-store.ts';
import { scheduler } from './scheduler.ts';
import { sessionChat } from './session-chat.ts';
import type { Session, SessionState } from '../shared/types.ts';

/** Answers to the last question put to workers, if that is the last thing the user said. */
export function conversation(session: Session): { asked: boolean; pending: boolean; answers: Array<{ worker: string; text: string; failed?: boolean }> } {
  const history = sessionChat.history(session.id);
  const last = history.filter(m => m.sender === 'user').at(-1);
  if (!last?.to?.length) return { asked: false, pending: false, answers: [] };
  const answers = history
    .filter(m => m.peer && m.replyTo?.includes(last.id))
    .map(m => ({ worker: m.peer!, text: m.content, ...(m.sender === 'board' ? { failed: true } : {}) }));
  return { asked: true, pending: last.to.some(id => !answers.some(a => a.worker === id)), answers };
}

export function stateOf(session: Session): SessionState {
  const { data } = boardStore.get(session.id);
  const talk = conversation(session);
  if (Object.values(data.cards).some(c => c.state === 'needs_user')) return 'needs_answer';
  if (talk.pending) return 'working';
  if (data.brainstorm) return 'planning';
  if (data.goal.status === 'running') return data.goal.waitingReason && !scheduler.isBusy(session.id) ? 'waiting' : 'working';
  if (data.goal.status === 'paused') return 'paused';
  if (talk.asked) return talk.answers.every(a => a.failed) ? 'failed' : 'completed';
  return data.goal.status === 'completed' ? 'completed' : 'idle';
}
