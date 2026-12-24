import { Request, Response, Router } from 'express';
import { getSession } from '../session-store.ts';
import { sessionChat } from '../session-chat.ts';
import { approvePlan, handleUserInput, reviewChanges, stopGoal, stopPlanning } from '../team.ts';
import { ChatMode, ReviewComment, Session } from '../../shared/types.ts';
import { BoardError } from '../board.ts';

export const goalRouter = Router();

const MODES: ChatMode[] = ['build', 'plan', 'goal', 'ask'];

/** The conversation for a session: the user's messages and what the board reported back. With ?download=1 as a file to keep. */
goalRouter.get('/sessions/:id/chat', (req, res) => {
  const session = getSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Session not found' });
  const messages = sessionChat.history(session.id);
  if (req.query.download === 'true' || req.query.download === '1') {
    // Characters a file name cannot have on one of the systems Smith runs on.
    const name = session.name.replace(/[\\/:*?"<>|\x00-\x1f]+/g, '-').slice(0, 80).trim() || 'session';
    // Encoded, because Node does not send an accented letter in a header as it is.
    const encoded = encodeURIComponent(`${name}-conversation.json`).replace(/['()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    res.setHeader('Content-Disposition', `attachment; filename="conversation.json"; filename*=UTF-8''${encoded}`);
    return res.type('json').send(JSON.stringify({ sessionId: session.id, name: session.name, branch: session.worktree.branch, exportedAt: new Date().toISOString(), count: messages.length, messages }, null, 2));
  }
  res.json({ sessionId: session.id, count: messages.length, messages });
});

/**
 * Whatever the user types in the session chat. A first message starts a goal; later ones
 * answer the team's question, resume a paused goal, or become a new card. `mode` "plan" thinks a
 * goal through with the strongest workers first, "goal" works in rounds until the checks in `until`
 * pass, and "ask" wants an answer and no work. `file`
 * is a text file sent along, such as a finished plan.
 */
goalRouter.post('/sessions/:id/goal', (req, res) => {
  const session = getSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Session not found' });

  const { goal = '', mode = 'build', file, until } = req.body || {};
  if (!MODES.includes(mode)) return res.status(400).json({ error: `mode must be one of ${MODES.join(', ')}` });
  if (file !== undefined && (typeof file?.name !== 'string' || typeof file?.text !== 'string' || !file.text.trim())) {
    return res.status(400).json({ error: 'file needs a name and text that is not empty' });
  }
  if (typeof goal !== 'string' || (!goal.trim() && !file)) {
    return res.status(400).json({ error: 'goal string is required' });
  }

  try {
    const message = handleUserInput(session, goal, mode, file && { name: file.name, text: file.text }, until);
    res.json({ status: 'success', sessionId: session.id, message });
  } catch (err: any) {
    res.status(err instanceof BoardError ? 400 : 500).json({ error: err.message });
  }
});

/** The user's comments on lines of the diff; they become one card for the team. */
goalRouter.post('/sessions/:id/review', (req, res) => {
  const session = getSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Session not found' });
  const given: any[] = Array.isArray(req.body?.comments) ? req.body.comments : [];
  const comments: ReviewComment[] = given
    .filter(c => typeof c?.file === 'string' && c.file && Number.isInteger(c.line) && typeof c.text === 'string' && c.text.trim())
    .map(c => ({ file: c.file, line: c.line, removed: c.removed === true, code: String(c.code ?? ''), text: c.text.trim(), cardId: typeof c.cardId === 'string' ? c.cardId : undefined }));
  if (comments.length === 0 || comments.length !== given.length) return res.status(400).json({ error: 'comments need a file, a line and text' });
  try {
    const message = reviewChanges(session, comments);
    if (message.kind === 'error') return res.status(400).json({ error: message.content });
    res.json({ status: 'success', message });
  } catch (err: any) {
    res.status(err instanceof BoardError ? 400 : 500).json({ error: err.message });
  }
});

const planAction = (act: (session: Session) => unknown) => (req: Request, res: Response) => {
  const session = getSession(String(req.params.id));
  if (!session) return res.status(404).json({ error: 'Session not found' });
  try {
    res.json({ status: 'success', message: act(session) });
  } catch (err: any) {
    res.status(err instanceof BoardError ? 400 : 500).json({ error: err.message });
  }
};

/** The user approves the draft plan and the team starts on it, or drops plan mode. */
goalRouter.post('/sessions/:id/plan/start', planAction(approvePlan));
goalRouter.post('/sessions/:id/plan/stop', planAction(stopPlanning));

/** The user ends a paused goal of Goal mode and keeps what is finished. */
goalRouter.post('/sessions/:id/goal/stop', planAction(stopGoal));
