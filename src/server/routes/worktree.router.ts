import { Request, Response, Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { getSession, sessionStore } from '../session-store.ts';
import { inQueue } from '../board-tools.ts';
import { worktreeManager } from '../worktree-manager.ts';
import { scheduler } from '../scheduler.ts';
import { ArtifactType, ChangeSet, MessageArtifact, Session } from '../../shared/types.ts';

export const worktreeRouter = Router();

export const MIME_MAP: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.mmd': 'text/plain; charset=utf-8',
  '.mermaid': 'text/plain; charset=utf-8',
  '.json': 'application/json',
  '.pdf': 'application/pdf',
  '.zip': 'application/zip',
  '.txt': 'text/plain; charset=utf-8',
  '.ts': 'text/plain; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.css': 'text/css; charset=utf-8'
};

export function classifyArtifactType(extOrPath: string): ArtifactType {
  const ext = extOrPath.startsWith('.') && extOrPath.lastIndexOf('.') === 0
    ? extOrPath.toLowerCase()
    : path.extname(extOrPath).toLowerCase();
  if (['.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp'].includes(ext)) return 'image';
  if (['.mmd', '.mermaid'].includes(ext)) return 'mermaid';
  if (['.html', '.htm'].includes(ext)) return 'html';
  return 'other';
}

worktreeRouter.get('/sessions/:id/worktree', async (req, res) => {
  const session = getSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Session not found' });

  const info = await worktreeManager.getWorktreeInfo(
    session.worktree.path,
    session.worktree.branch,
    session.worktree.baseBranch
  );

  res.json(info);
});

worktreeRouter.get('/sessions/:id/worktree/diff', async (req, res) => {
  const session = getSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Session not found' });

  const diff = await worktreeManager.getDiff(session.worktree.path);
  res.json({
    sessionId: session.id,
    branch: session.worktree.branch,
    diff
  });
});

worktreeRouter.get('/sessions/:id/worktree/summary', async (req, res) => {
  const session = getSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Session not found' });

  const summary = await worktreeManager.getDiffSummary(
    session.worktree.path,
    session.worktree.branch,
    session.worktree.baseBranch
  );

  res.json(summary);
});

/** Runs a handler that reads the session's git worktree, and reports its failures as JSON. */
const reading = (handler: (session: Session, query: Record<string, string | undefined>) => Promise<{ status?: number; body: unknown }>) =>
  async (req: Request, res: Response) => {
    const session = getSession(String(req.params.id));
    if (!session) return res.status(404).json({ error: 'Session not found' });
    if (!(await worktreeManager.isWorktreeRoot(session.worktree.path))) {
      return res.status(409).json({ error: 'This session has no git worktree to read.' });
    }
    // A repeated parameter arrives as an array; only plain values are meant here.
    const query = Object.fromEntries(Object.entries(req.query).filter(([, v]) => typeof v === 'string')) as Record<string, string>;
    try {
      const { status = 200, body } = await handler(session, query);
      res.status(status).json(body);
    } catch (err: any) {
      const invalid = /^Invalid git/.test(err.message);
      res.status(invalid ? 400 : 500).json({ error: invalid ? err.message : String(err.stderr || err.message).trim() });
    }
  };

/**
 * Changed files, by set: the session branch since it left its base (uncommitted files
 * included), or with ?turn= what that turn did, one set per card.
 */
worktreeRouter.get('/sessions/:id/worktree/changes', reading(async (session, { turn }) => {
  const dir = session.worktree.path;
  let ranges: Array<Omit<ChangeSet, 'files'>>;
  if (turn) {
    const record = scheduler.recentTurns(session.id).find(t => t.id === turn);
    if (!record) return { status: 404, body: { error: 'That turn is no longer remembered.' } };
    ranges = record.changes || [];
  } else {
    ranges = [{ from: await worktreeManager.forkPoint(dir, session.worktree.baseBranch), to: await worktreeManager.snapshot(dir) }];
  }
  let sets: ChangeSet[];
  try {
    sets = await Promise.all(ranges.map(async range => ({ ...range, files: await worktreeManager.changedFiles(dir, range.from, range.to) })));
  } catch (err: any) {
    // Nothing refers to the trees of a turn, so Git clears them away after some weeks.
    if (turn && /bad object|not a valid object|not a tree object/i.test(String(err.stderr || err.message))) return { status: 410, body: { error: 'Git has cleaned up the files of that turn.' } };
    throw err;
  }
  return { body: { sets } };
}));

/** The diff of one file between two trees that /worktree/changes named. */
worktreeRouter.get('/sessions/:id/worktree/changes/patch', reading(async (session, { from, to, path: file, old }) => {
  if (!file) return { status: 400, body: { error: 'path query parameter is required' } };
  return { body: { patch: await worktreeManager.filePatch(session.worktree.path, from!, to!, file, old) } };
}));

const MAX_TEXT = 1_000_000;

/** Every file of the session's worktree, for finding one by its name. */
worktreeRouter.get('/sessions/:id/worktree/files', reading(async session => ({ body: { files: await worktreeManager.files(session.worktree.path) } })));

/** The Markdown files on the session branch or, with ?path=, the text of any file, now or in tree ?at=. */
worktreeRouter.get('/sessions/:id/worktree/markdown', reading(async (session, { path: file, at }) => {
  const dir = session.worktree.path;
  const tree = at || (await worktreeManager.snapshot(dir));
  if (!file) return { body: { files: await worktreeManager.markdownFiles(dir, tree) } };
  let content: string | undefined;
  try {
    content = await worktreeManager.fileAt(dir, tree, file);
  } catch (err: any) {
    if (err.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw err;
    return { status: 413, body: { error: 'This file is too large to show here.' } };
  }
  if (content && content.length > MAX_TEXT) return { status: 413, body: { error: 'This file is too large to show here.' } };
  if (content?.includes('\0')) return { status: 415, body: { error: 'This is not a text file.' } };
  return content === undefined ? { status: 404, body: { error: `${file} does not exist here.` } } : { body: { path: file, content } };
}));

/**
 * Serves or downloads a file from the session's worktree with proper Content-Type & security traversal checks.
 */
worktreeRouter.get('/sessions/:id/worktree/file', (req, res) => {
  const session = getSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Session not found' });

  const reqPath = req.query.path as string;
  if (!reqPath) return res.status(400).json({ error: 'path query parameter is required' });

  // Resolve inside worktree or fallback to repoPath
  let fullPath = path.resolve(session.worktree.path, reqPath);
  if (!fs.existsSync(fullPath)) {
    fullPath = path.resolve(session.repoPath, reqPath);
  }

  // Prevent path traversal: compare real paths segment-wise so sibling directories that merely
  // share a prefix (/repo vs /repo-secrets) and symlinks pointing outside are both rejected.
  const realOrResolved = (p: string) => {
    try { return fs.realpathSync(p); } catch { return path.resolve(p); }
  };
  const isInside = (root: string, target: string) => {
    const rel = path.relative(root, target);
    return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel));
  };
  const normTarget = realOrResolved(fullPath);
  const roots = [session.worktree.path, session.repoPath].map(realOrResolved);

  if (!roots.some(root => isInside(root, normTarget))) {
    return res.status(403).json({ error: 'Access denied: path outside session workspace' });
  }

  if (!fs.existsSync(normTarget) || fs.statSync(normTarget).isDirectory()) {
    return res.status(404).json({ error: 'File not found' });
  }

  const ext = path.extname(normTarget).toLowerCase();
  const contentType = MIME_MAP[ext] || 'application/octet-stream';
  res.setHeader('Content-Type', contentType);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  // Agent-generated HTML/SVG must not run with the app's origin (it could call this API).
  res.setHeader('Content-Security-Policy', 'sandbox allow-scripts allow-forms allow-modals');

  if (req.query.download === 'true' || req.query.download === '1') {
    const safeName = path.basename(normTarget).replace(/["\\\r\n]/g, '_');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
  }

  // Session worktrees live under ".worktrees/", which send() would otherwise 404 as a dotfile path.
  res.sendFile(normTarget, { dotfiles: 'allow' });
});

/**
 * Lists generated artifacts in the session worktree.
 */
worktreeRouter.get('/sessions/:id/worktree/artifacts', (req, res) => {
  const session = getSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Session not found' });

  const artifacts: MessageArtifact[] = [];
  const searchDirs = [session.worktree.path, path.join(session.worktree.path, 'artifacts'), path.join(session.worktree.path, 'dist')];

  for (const dir of searchDirs) {
    if (fs.existsSync(dir)) {
      try {
        const entries = fs.readdirSync(dir, { withFileTypes: true });
        for (const e of entries) {
          if (!e.isDirectory()) {
            const ext = path.extname(e.name).toLowerCase();
            const filePath = path.join(dir, e.name);
            const stats = fs.statSync(filePath);
            const type = classifyArtifactType(ext);

            artifacts.push({
              id: `art-${e.name}-${stats.mtimeMs}`,
              name: e.name,
              path: path.relative(session.worktree.path, filePath),
              type,
              mimeType: MIME_MAP[ext] || 'application/octet-stream',
              sizeBytes: stats.size,
              url: `/api/v1/sessions/${session.id}/worktree/file?path=${encodeURIComponent(path.relative(session.worktree.path, filePath))}`
            });
          }
        }
      } catch {}
    }
  }

  res.json({ sessionId: session.id, count: artifacts.length, artifacts });
});

worktreeRouter.post('/sessions/:id/worktree/commit', async (req, res) => {
  const session = getSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Session not found' });

  const { message } = req.body;
  if (!message) return res.status(400).json({ error: 'commit message is required' });

  try {
    const output = await worktreeManager.commit(session.worktree.path, message);
    res.json({ status: 'committed', message, output });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

worktreeRouter.post('/sessions/:id/worktree/merge', async (req, res) => {
  const session = getSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Session not found' });

  const base = session.worktree.baseBranch || 'main';
  const merge = () => worktreeManager.mergeWorktree(session.repoPath, session.worktree.branch, base);
  // Another session may own the branch merged into. Its card merges and this one must not run at once.
  const target = await worktreeManager.mergeTarget(session.repoPath, base).then(t => t.branch, () => base);
  const owner = sessionStore.list().find(s => s.repoPath === session.repoPath && s.worktree.branch === target);
  const result = await (owner ? inQueue(owner.id, merge) : merge());

  res.json(result);
});

worktreeRouter.get('/sessions/:id/worktree/branch', async (req, res) => {
  const session = getSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Session not found' });

  try {
    res.json(await worktreeManager.branchState(session.repoPath, session.worktree));
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

worktreeRouter.post('/sessions/:id/worktree/push', async (req, res) => {
  const session = getSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Session not found' });

  res.json(await worktreeManager.pushBranch(session.repoPath, session.worktree));
});

worktreeRouter.post('/sessions/:id/worktree/discard', async (req, res) => {
  const session = getSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Session not found' });

  const result = await worktreeManager.discardWorktree(
    session.repoPath,
    session.worktree.path,
    session.worktree.branch
  );

  res.json(result);
});
