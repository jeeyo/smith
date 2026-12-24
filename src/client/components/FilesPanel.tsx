import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, BookOpen, ChevronRight, FileText, Loader2, MessageSquarePlus, RefreshCw, Send, X } from 'lucide-react';
import { ChangedFile, ChangeSet, ReviewComment } from '../../shared/types.ts';
import { DraftPlan, TurnRecord } from '../../shared/board.ts';
import { parsePatch, PatchLine } from '../../shared/patch.ts';
import { MarkdownContent } from './MarkdownContent.tsx';
import { peerTint } from './BoardView.tsx';

/** What the panel beside the chat shows. */
export interface FilesView {
  tab: 'branch' | 'turn' | 'docs' | 'plan';
  /** A particular turn; without it, the last one that changed files. */
  turnId?: string;
  /** A file being read, as it is now or in git tree `at`. */
  doc?: { path: string; at?: string };
}

interface FilesPanelProps {
  sessionId: string;
  baseBranch: string;
  /** The branch the session continues and the commit it was at, unless the session has one of its own. */
  continued?: { branch: string; startCommit: string };
  recentTurns: TurnRecord[];
  /** The draft being discussed in plan mode. */
  plan?: DraftPlan;
  view: FilesView;
  onView: (view: FilesView) => void;
  onClose: () => void;
  /** Remarks on the diff that were not sent yet. */
  comments?: ReviewComment[];
  onComments?: (comments: ReviewComment[]) => void;
  /** Gives them to the team; returns what went wrong, if anything. */
  onSendComments?: () => Promise<string | null>;
}

/** Lines of one file's diff drawn at first; the rest follow on request. */
const FIRST_LINES = 600;
/** Up to this many files, small diffs start open. */
const OPEN_FILES = 8;
const OPEN_LINES = 300;

const isImage = (file: string) => /\.(png|jpe?g|gif|svg|webp)$/i.test(file);
export const isMarkdown = (file: string) => /\.(md|mdx|markdown)$/i.test(file);

/** Turns that changed files, newest first. */
export const turnsWithChanges = (turns: TurnRecord[]) => turns.filter(t => t.changes?.length).reverse();

/**
 * Where a link in a Markdown file leads: a place in the same file, another file of the
 * repository, or an address outside it.
 */
export function resolveLink(from: string, href: string): { anchor: string } | { file: string } | { url: string } | null {
  if (href.startsWith('#')) return { anchor: decode(href.slice(1)) };
  const root = 'http://repo.invalid/';
  try {
    const url = new URL(href, root + from.split('/').map(encodeURIComponent).join('/'));
    if (url.href.startsWith(root)) return { file: decode(url.pathname.slice(1)) };
    return ['http:', 'https:', 'mailto:'].includes(url.protocol) ? { url: url.href } : null;
  } catch {
    return null;
  }
}

function decode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** The name GitHub gives a heading, which is what links within a file use. */
const headingId = (text: string) => text.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');

/** Front matter would be drawn as a rule and a heading; show it as the data it is. */
const withFrontMatter = (text: string) => text.replace(/^---\r?\n([\s\S]*?)\r?\n---[ \t]*(\r?\n|$)/, '```yaml\n$1\n```\n');

/** Writes a spec's task list out as the cards it stands for; one that cannot be read stays as it is. */
export function readableTasks(text: string): string {
  return text.replace(/```smith-tasks\s*\n([\s\S]*?)```/, (block, json) => {
    try {
      const parsed = JSON.parse(json);
      const tasks: any[] = Array.isArray(parsed) ? parsed : parsed.tasks;
      const title = (id: unknown) => tasks.find(t => String(t.id) === String(id))?.title || id;
      const cards = tasks.map((t, i) =>
        [
          `${i + 1}. **${t.title}**${t.description ? `: ${String(t.description).replace(/\s*\n\s*/g, ' ')}` : ''}`,
          ...(t.acceptance || []).map((a: string) => `    - Done when: ${a}`),
          t.fileScope?.length ? `    - Files: ${t.fileScope.map((f: string) => `\`${f}\``).join(', ')}` : '',
          t.dependsOn?.length ? `    - After: ${t.dependsOn.map(title).join(', ')}` : ''
        ].filter(Boolean).join('\n')
      );
      const verify = parsed.verify?.length ? `\n\nVerified with ${parsed.verify.map((v: string) => `\`${v}\``).join(', ')}.` : '';
      return `## Cards\n\n${cards.join('\n')}${verify}\n`;
    } catch {
      return block;
    }
  });
}

/** Loads JSON. A changed `version` loads it again behind what is on screen. */
function useJson<T>(url: string | null, version: unknown = 0): { data?: T; error?: string; loading: boolean } {
  const [state, setState] = useState<{ url: string | null; data?: T; error?: string; loading: boolean }>({ url: null, loading: false });
  useEffect(() => {
    if (!url) return;
    const abort = new AbortController();
    setState(prev => (prev.url === url ? { ...prev, loading: true } : { url, loading: true }));
    fetch(url, { signal: abort.signal })
      .then(async res => {
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Could not load.');
        setState({ url, data, loading: false });
      })
      .catch(err => {
        if (!abort.signal.aborted) setState({ url, error: err.message, loading: false });
      });
    return () => abort.abort();
  }, [url, version]);
  return state.url === url ? state : { loading: !!url };
}

const Notice: React.FC<{ children: React.ReactNode }> = ({ children }) => <div className="text-xs text-ink-400 py-16 px-6 text-center leading-relaxed">{children}</div>;
const Loading = () => <Notice><Loader2 aria-label="Loading" className="w-4 h-4 animate-spin inline" /></Notice>;

const LINE_TONE = { add: 'bg-moss-50', del: 'bg-rose-50', same: '' };
const LINE_MARK = { add: '+', del: '−', same: '' };

/** The remarks on one file of a diff, and how to change them. */
interface Remarks {
  list: ReviewComment[];
  save: (line: PatchLine, text: string) => void;
}
const isOn = (c: ReviewComment, line: PatchLine) => c.line === (line.new ?? line.old) && !!c.removed === (line.new === undefined);

const RemarkBox: React.FC<{ text: string; onSave: (text: string) => void; onCancel: () => void }> = ({ text: before, onSave, onCancel }) => {
  const [text, setText] = useState(before);
  return (
    <div className="px-3 py-2 bg-ink-50 border-y border-ink-200 font-sans">
      <textarea
        autoFocus
        aria-label="Comment on this line"
        value={text}
        onChange={e => setText(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Escape') onCancel();
          else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); onSave(text); }
        }}
        rows={Math.min(6, Math.max(2, text.split('\n').length))}
        placeholder="What should change here?"
        className="w-full bg-ink-0 border border-ink-200 rounded px-2.5 py-2 text-[12px] text-ink-900 placeholder-ink-400 focus:outline-none focus:border-jade-300 resize-none"
      />
      <div className="mt-1.5 flex items-center gap-1.5 text-[11.5px]">
        <button onClick={() => onSave(text)} className="px-2.5 py-1 rounded bg-jade-400 hover:bg-jade-500 text-ink-25 font-medium">{before && !text.trim() ? 'Remove comment' : 'Save comment'}</button>
        <button onClick={onCancel} className="px-2 py-1 text-ink-500 hover:text-ink-800">Cancel</button>
      </div>
    </div>
  );
};

export const PatchView: React.FC<{ patch: string; remarks?: Remarks }> = ({ patch, remarks }) => {
  const [writing, setWriting] = useState<string | null>(null);
  const { binary, hunks } = useMemo(() => parsePatch(patch), [patch]);
  const total = hunks.reduce((n, h) => n + h.lines.length, 0);
  const [all, setAll] = useState(false);
  if (binary) return <div className="px-3 py-3 text-[11.5px] text-ink-400">Binary file; there is no text to compare.</div>;
  if (total === 0) return <div className="px-3 py-3 text-[11.5px] text-ink-400">No lines changed.</div>;

  let room = all ? Infinity : FIRST_LINES;
  return (
    <div className="font-mono text-[11px] leading-[1.6] select-text">
      {hunks.map((hunk, i) => {
        if (room <= 0) return null;
        const lines = hunk.lines.slice(0, room);
        room -= lines.length;
        return (
          <div key={i}>
            <div className="px-3 py-0.5 bg-ink-50 text-ink-400 truncate">⋯ {hunk.context}</div>
            {lines.map((line, j) => {
              const remark = remarks?.list.find(c => isOn(c, line));
              const at = `${i}:${j}`;
              return (
              <React.Fragment key={j}>
              <div className={`group relative flex ${LINE_TONE[line.kind]}`}>
                {remarks && (
                  // Not in the tab order: a diff has hundreds of lines.
                  <button
                    tabIndex={-1}
                    onClick={() => setWriting(at)}
                    aria-label={`Comment on line ${line.new ?? line.old}`}
                    title="Comment on this line"
                    className="absolute left-0 inset-y-0 w-[72px] flex items-start pl-0.5 text-jade-700 opacity-0 hover:opacity-100 focus:opacity-100 group-hover:opacity-100"
                  >
                    <MessageSquarePlus className="w-3.5 h-3.5 mt-px bg-jade-200 rounded-sm" />
                  </button>
                )}
                <span className="w-9 flex-shrink-0 pr-1.5 text-right text-ink-400 select-none">{line.old}</span>
                <span className="w-9 flex-shrink-0 pr-1.5 text-right text-ink-400 select-none">{line.new}</span>
                <span className={`w-4 flex-shrink-0 text-center select-none ${line.kind === 'add' ? 'text-moss-600' : 'text-rose-600'}`}>{LINE_MARK[line.kind]}</span>
                <span className="flex-1 min-w-0 pr-3 whitespace-pre-wrap [overflow-wrap:anywhere] text-ink-800">
                  {line.text || ' '}
                  {line.noNewline && <span className="text-ink-400 select-none" title="No line break at the end of the file"> ⏎̸</span>}
                </span>
              </div>
              {remarks && writing === at ? (
                <RemarkBox text={remark?.text || ''} onSave={text => { remarks.save(line, text.trim()); setWriting(null); }} onCancel={() => setWriting(null)} />
              ) : remark ? (
                <button onClick={() => setWriting(at)} title="Change this comment" className="w-full flex items-start gap-2 px-3 py-1.5 bg-jade-50 border-y border-jade-200 font-sans text-[12px] text-left text-jade-700 whitespace-pre-wrap [overflow-wrap:anywhere]">
                  <MessageSquarePlus className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" /> {remark.text}
                </button>
              ) : null}
              </React.Fragment>
              );
            })}
          </div>
        );
      })}
      {!all && total > FIRST_LINES && (
        <button onClick={() => setAll(true)} className="w-full py-2 text-jade-600 hover:bg-jade-50 font-sans">Show the other {total - FIRST_LINES} lines</button>
      )}
    </div>
  );
};

const STATUS_TONE: Record<ChangedFile['status'], string> = {
  added: 'bg-moss-100 text-moss-700',
  modified: 'bg-sky-100 text-sky-700',
  deleted: 'bg-rose-100 text-rose-700',
  renamed: 'bg-plum-100 text-plum-700'
};

const FileDiff: React.FC<{ sessionId: string; set: ChangeSet; file: ChangedFile; startOpen: boolean; onRead: () => void; comments?: ReviewComment[]; onComments?: (comments: ReviewComment[]) => void }> = ({ sessionId, set, file, startOpen, onRead, comments = [], onComments }) => {
  const [open, setOpen] = useState(startOpen);
  const query = new URLSearchParams({ from: set.from, to: set.to, path: file.file, ...(file.oldFile ? { old: file.oldFile } : {}) });
  const { data, error } = useJson<{ patch: string }>(open ? `/api/v1/sessions/${sessionId}/worktree/changes/patch?${query}` : null);
  const isHere = (c: ReviewComment) => c.file === file.file && c.cardId === set.cardId;
  const here = comments.filter(isHere);
  const remarks: Remarks | undefined = onComments && {
    list: here,
    save: (line, text) => {
      const rest = comments.filter(c => !(isHere(c) && isOn(c, line)));
      onComments(text ? [...rest, { file: file.file, line: (line.new ?? line.old)!, removed: line.new === undefined, code: line.text, text, cardId: set.cardId }] : rest);
    }
  };
  return (
    <div className="rounded-xl bg-ink-0 shadow-soft">
      <div className={`sticky top-0 z-10 bg-ink-0 flex items-center gap-2 pr-2 ${open ? 'rounded-t-xl border-b border-ink-100' : 'rounded-xl'}`}>
        <button onClick={() => setOpen(!open)} aria-expanded={open} className="flex-1 min-w-0 flex items-center gap-2 pl-2.5 py-2 text-left text-[11.5px]">
          <ChevronRight className={`w-3.5 h-3.5 flex-shrink-0 text-ink-400 transition-transform ${open ? 'rotate-90' : ''}`} />
          <span className="font-mono text-ink-800 [overflow-wrap:anywhere]">
            {file.oldFile && <span className="text-ink-400">{file.oldFile} → </span>}
            {file.file}
          </span>
          <span className={`px-1.5 rounded text-[10px] flex-shrink-0 ${STATUS_TONE[file.status]}`}>{file.status}</span>
          {here.length > 0 && <span className="px-1.5 rounded text-[10px] flex-shrink-0 bg-jade-100 text-jade-700">{here.length} comment{here.length === 1 ? '' : 's'}</span>}
          <span className="ml-auto font-mono text-[11px] flex-shrink-0">
            <span className="text-moss-600">+{file.additions}</span> <span className="text-rose-600">−{file.deletions}</span>
          </span>
        </button>
        {file.status !== 'deleted' && (
          <button onClick={onRead} title="Read the whole file" className="flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] text-jade-700 bg-jade-50 hover:bg-jade-100">
            <BookOpen className="w-3 h-3" /> Read
          </button>
        )}
      </div>
      {open && (
        <div className="overflow-hidden rounded-b-xl">
          {data ? <PatchView patch={data.patch} remarks={remarks} /> : <div className="px-3 py-3 text-[11.5px] text-ink-400">{error || 'Loading…'}</div>}
        </div>
      )}
    </div>
  );
};

const Changes: React.FC<{ sessionId: string; sets: ChangeSet[]; empty: string; onRead: (set: ChangeSet, file: string) => void; comments?: ReviewComment[]; onComments?: (comments: ReviewComment[]) => void }> = ({ sessionId, sets, empty, onRead, comments, onComments }) => {
  const files = sets.flatMap(s => s.files);
  if (files.length === 0) return <Notice>{empty}</Notice>;
  const sum = (key: 'additions' | 'deletions') => files.reduce((n, f) => n + f[key], 0);
  return (
    <div className="px-3 sm:px-4 pb-6 space-y-2">
      <div className="text-[11.5px] text-ink-500 px-1">
        {files.length} file{files.length === 1 ? '' : 's'} <span className="ml-1 font-mono text-moss-600">+{sum('additions')}</span> <span className="font-mono text-rose-600">−{sum('deletions')}</span>
      </div>
      {sets.map((set, i) => (
        <React.Fragment key={`${set.cardId}-${i}`}>
          {sets.length > 1 && set.files.length > 0 && <div className="px-1 pt-2 text-[11px] font-mono text-ink-500">{set.cardId}</div>}
          {set.files.map(file => (
            <FileDiff
              key={file.file}
              sessionId={sessionId}
              set={set}
              file={file}
              startOpen={files.length <= OPEN_FILES && file.additions + file.deletions <= OPEN_LINES}
              onRead={() => onRead(set, file.file)}
              comments={comments}
              onComments={onComments}
            />
          ))}
        </React.Fragment>
      ))}
    </div>
  );
};

/** A file that is not Markdown, with line numbers. */
const Source: React.FC<{ content: string }> = ({ content }) => {
  const lines = content.replace(/\n$/, '').split('\n');
  return (
    <div className="flex font-mono text-[11.5px] leading-[1.6] pb-12">
      <pre aria-hidden className="flex-shrink-0 pl-3 pr-3 text-right text-ink-400 select-none">{lines.map((_, i) => i + 1).join('\n')}</pre>
      <pre tabIndex={0} aria-label="File contents" className="flex-1 min-w-0 pr-4 overflow-x-auto text-ink-800 select-text">{lines.join('\n')}</pre>
    </div>
  );
};

const Reader: React.FC<{ sessionId: string; doc: NonNullable<FilesView['doc']>; version: unknown; onOpen: (path: string) => void }> = ({ sessionId, doc, version, onOpen }) => {
  const query = new URLSearchParams({ path: doc.path, ...(doc.at ? { at: doc.at } : {}) });
  const picture = isImage(doc.path);
  const { data, error } = useJson<{ content: string }>(picture ? null : `/api/v1/sessions/${sessionId}/worktree/markdown?${query}`, version);
  if (picture) return <div className="p-4"><img src={`/api/v1/sessions/${sessionId}/worktree/file?${new URLSearchParams({ path: doc.path })}`} alt={doc.path} className="max-w-full mx-auto" /></div>;
  if (error) return <Notice>{error}</Notice>;
  if (!data) return <Loading />;
  if (!isMarkdown(doc.path) && data.content.trim()) return <Source content={data.content} />;
  return <Document sessionId={sessionId} path={doc.path} content={data.content} onOpen={onOpen} />;
};

/** A whole Markdown file, with links and images that lead where they would in the repository. */
const Document: React.FC<{ sessionId: string; path: string; content: string; onOpen: (path: string) => void }> = ({ sessionId, path, content, onOpen }) => {
  const bodyRef = useRef<HTMLDivElement>(null);
  const fileUrl = (file: string) => `/api/v1/sessions/${sessionId}/worktree/file?${new URLSearchParams({ path: file })}`;

  const follow = (event: React.MouseEvent) => {
    const href = (event.target as Element).closest('a')?.getAttribute('href');
    if (!href) return;
    // Following it here would replace the whole app.
    event.preventDefault();
    const target = resolveLink(path, href);
    if (!target) return;
    if ('anchor' in target) {
      const headings = Array.from(bodyRef.current?.querySelectorAll('h1,h2,h3,h4,h5,h6') || []);
      headings.find(h => headingId(h.textContent || '') === target.anchor.toLowerCase())?.scrollIntoView({ behavior: 'smooth' });
    } else if ('file' in target && isMarkdown(target.file)) onOpen(target.file);
    else window.open('file' in target ? fileUrl(target.file) : target.url, '_blank', 'noopener,noreferrer');
  };

  if (!content.trim()) return <Notice>This file is empty.</Notice>;
  return (
    <div ref={bodyRef} onClick={follow} className="px-5 sm:px-8 pt-2 pb-12 max-w-3xl mx-auto">
      <MarkdownContent
        content={readableTasks(withFrontMatter(content))}
        breaks={false}
        imageUrl={src => {
          const target = resolveLink(path, src);
          return target && 'file' in target ? fileUrl(target.file) : src;
        }}
      />
    </div>
  );
};

const DocList: React.FC<{ sessionId: string; version: unknown; onOpen: (path: string) => void }> = ({ sessionId, version, onOpen }) => {
  const { data, error } = useJson<{ files: string[] }>(`/api/v1/sessions/${sessionId}/worktree/markdown`, version);
  const [filter, setFilter] = useState('');
  if (error) return <Notice>{error}</Notice>;
  if (!data) return <Loading />;
  if (data.files.length === 0) return <Notice>There are no Markdown files on this branch.</Notice>;
  const shown = data.files.filter(f => f.toLowerCase().includes(filter.trim().toLowerCase()));
  return (
    <div className="px-3 sm:px-4 pb-6">
      <input
        value={filter}
        onChange={e => setFilter(e.target.value)}
        aria-label="Find a Markdown file"
        placeholder={`Find in ${data.files.length} Markdown file${data.files.length === 1 ? '' : 's'}…`}
        className="w-full mb-2 px-3 py-2 rounded-xl bg-ink-0 shadow-soft text-[12px] text-ink-900 placeholder-ink-400 focus:outline-none focus:ring-1 focus:ring-jade-300"
      />
      {shown.map(file => {
        const cut = file.lastIndexOf('/') + 1;
        return (
          <button key={file} onClick={() => onOpen(file)} className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left text-[12px] hover:bg-ink-100">
            <FileText className="w-3.5 h-3.5 flex-shrink-0 text-ink-400" />
            <span className="min-w-0 [overflow-wrap:anywhere]">
              <span className="text-ink-400">{file.slice(0, cut)}</span>
              <span className="text-ink-800">{file.slice(cut)}</span>
            </span>
          </button>
        );
      })}
      {shown.length === 0 && <Notice>No file name matches.</Notice>}
    </div>
  );
};

const TABS: Array<[FilesView['tab'], string]> = [
  ['branch', 'This branch'],
  ['turn', 'Last turn'],
  ['docs', 'Markdown']
];

export const FilesPanel: React.FC<FilesPanelProps> = ({ sessionId, baseBranch, continued, recentTurns, plan, view, onView, onClose, comments = [], onComments, onSendComments }) => {
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState('');
  const sendComments = async () => {
    setSending(true);
    setProblem((await onSendComments!()) || '');
    setSending(false);
  };
  const [reloads, setReloads] = useState(0);
  const turns = turnsWithChanges(recentTurns);
  const turn = view.turnId ? turns.find(t => t.id === view.turnId) : turns[0];
  // Files on the branch move when a turn ends; a turn's own trees never do.
  const version = `${recentTurns.at(-1)?.id}:${reloads}`;
  const changesUrl = view.doc || view.tab === 'docs' || view.tab === 'plan' ? null : view.tab === 'branch' ? '' : turn ? `?turn=${turn.id}` : null;
  const { data, error, loading } = useJson<{ sets: ChangeSet[] }>(
    changesUrl === null ? null : `/api/v1/sessions/${sessionId}/worktree/changes${changesUrl}`,
    view.tab === 'branch' ? version : 0
  );

  return (
    <section aria-label="Files" className="h-full flex flex-col bg-ink-25 min-w-0">
      <div className="px-3 sm:px-4 pt-3 pb-2.5 flex items-center gap-1 flex-shrink-0">
        {view.doc ? (
          <>
            <button onClick={() => onView({ ...view, doc: undefined })} aria-label="Back" title="Back" className="p-1.5 rounded-lg text-ink-500 hover:text-ink-800 hover:bg-ink-100">
              <ArrowLeft className="w-4 h-4" />
            </button>
            <span className="min-w-0 truncate font-mono text-[12px] text-ink-800" title={view.doc.path}>{view.doc.path}</span>
            {view.doc.at && <span className="flex-shrink-0 px-1.5 rounded bg-ink-100 text-ink-500 text-[10.5px]">as this turn left it</span>}
          </>
        ) : (
          ([...(plan ? [['plan', 'Plan']] : []), ...TABS] as typeof TABS).map(([tab, label]) => (
            <button
              key={tab}
              onClick={() => onView({ tab })}
              aria-pressed={view.tab === tab}
              className={`px-2.5 py-1 rounded text-[11.5px] whitespace-nowrap ${view.tab === tab ? 'bg-jade-100 text-jade-700 font-medium' : 'text-ink-500 hover:text-ink-800'}`}
            >
              {label}
            </button>
          ))
        )}
        <div className="ml-auto flex items-center flex-shrink-0">
          <button onClick={() => setReloads(n => n + 1)} aria-label="Reload" title="Reload" className="p-1.5 rounded-lg text-ink-400 hover:text-ink-800 hover:bg-ink-100">
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <button onClick={onClose} aria-label="Close files" title="Close" className="p-1.5 rounded-lg text-ink-400 hover:text-ink-800 hover:bg-ink-100">
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {!view.doc && view.tab === 'branch' && (
        <p className="px-4 sm:px-5 pb-2 text-[11px] text-ink-400 flex-shrink-0">
          {continued
            ? <>Everything on {continued.branch}, compared with {baseBranch}. The session started from <span className="font-mono">{continued.startCommit.slice(0, 7)}</span>.</>
            : <>Finished cards on this session's branch, compared with {baseBranch}.</>}
        </p>
      )}
      {!view.doc && view.tab === 'turn' && turn && (
        <div className="px-4 sm:px-5 pb-2 flex items-center gap-2 text-[11px] flex-shrink-0">
          <span className={`px-1.5 rounded font-medium flex-shrink-0 ${peerTint(turn.peer)}`}>@{turn.peer}</span>
          <select
            aria-label="Turn"
            value={view.turnId || ''}
            onChange={e => onView({ tab: 'turn', turnId: e.target.value || undefined })}
            className="min-w-0 bg-ink-0 shadow-soft rounded-lg px-2 py-1 text-ink-700 focus:outline-none max-md:!text-[14px]"
          >
            <option value="">Last turn that changed files</option>
            {turns.map(t => (
              <option key={t.id} value={t.id}>
                {new Date(t.endedAt || t.startedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · @{t.peer} · {[...new Set(t.changes!.map(c => c.cardId))].join(', ')}
              </option>
            ))}
          </select>
        </div>
      )}

      <div key={view.doc?.path || view.tab} className="flex-1 min-h-0 overflow-y-auto">
        {view.doc ? (
          <Reader sessionId={sessionId} doc={view.doc} version={version} onOpen={path => onView({ ...view, doc: { path, at: view.doc!.at } })} />
        ) : view.tab === 'plan' ? (
          plan ? (
            <Document sessionId={sessionId} path="plan.md" content={plan.text} onOpen={path => onView({ ...view, doc: { path } })} />
          ) : (
            <Notice>There is no draft plan. An approved one is on the board as cards.</Notice>
          )
        ) : view.tab === 'docs' ? (
          <DocList sessionId={sessionId} version={version} onOpen={path => onView({ ...view, doc: { path } })} />
        ) : changesUrl === null ? (
          <Notice>{view.turnId ? 'That turn is no longer remembered.' : 'No turn has changed files yet.'}</Notice>
        ) : error ? (
          <Notice>{error}</Notice>
        ) : !data ? (
          <Loading />
        ) : (
          <Changes
            key={turn && view.tab === 'turn' ? turn.id : 'branch'}
            sessionId={sessionId}
            sets={data.sets}
            empty={view.tab === 'branch' ? `Nothing on this branch differs from ${baseBranch} yet.` : 'The files ended up as they were before this turn.'}
            onRead={(set, path) => onView({ ...view, doc: { path, at: view.tab === 'turn' ? set.to : undefined } })}
            comments={comments}
            onComments={onComments}
          />
        )}
      </div>

      {onSendComments && comments.length > 0 && (
        <div className="flex-shrink-0 border-t border-ink-200 px-3 sm:px-4 py-2.5 flex flex-wrap items-center gap-2 text-[12px]">
          <span className="mr-auto text-ink-700">{comments.length} comment{comments.length === 1 ? '' : 's'} not sent yet</span>
          {problem && <span role="alert" className="w-full order-first text-rose-600">{problem}</span>}
          <button onClick={() => onComments?.([])} className="px-2 py-1.5 text-ink-500 hover:text-ink-800">Discard</button>
          <button onClick={sendComments} disabled={sending} className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-jade-400 hover:bg-jade-500 text-ink-25 font-medium disabled:opacity-40">
            <Send className="w-3.5 h-3.5" /> Send to team
          </button>
        </div>
      )}
    </section>
  );
};
