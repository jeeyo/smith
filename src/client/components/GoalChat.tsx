import React, { useEffect, useRef, useState } from 'react';
import { Check, Send, GitMerge, Trash2, FileCode, CheckCircle2, HelpCircle, PauseCircle, AlertCircle, LayoutGrid, Lightbulb, Loader2, MessageSquare, Paperclip, Rocket, Upload, X } from 'lucide-react';
import { BranchState, ChatFile, ChatMode, GoalChatMessage, MessageArtifact, ReviewComment, Session, WorktreeDiffSummary } from '../../shared/types.ts';
import { TurnStatus } from './TurnStatus.tsx';
import { groupTags, Taggable } from '../../shared/mentions.ts';
import { BoardData, BoardLogEntry, DEFAULT_TIER, GoalTerms, ReviewMode, Tier, TurnRecord } from '../../shared/board.ts';
import { ArtifactPreview } from './ArtifactPreview.tsx';
import { EMPTY_TERMS, GoalTermsForm, TermsDraft, toTerms } from './GoalTermsForm.tsx';
import { MarkdownContent } from './MarkdownContent.tsx';
import { BoardView, peerTint } from './BoardView.tsx';
import { FilesPanel, FilesView } from './FilesPanel.tsx';
import { Logo } from './Logo.tsx';

interface GoalChatProps {
  currentSession: Session | null;
  messages: GoalChatMessage[];
  board: BoardData | null;
  log: BoardLogEntry[];
  runningTurns: TurnRecord[];
  recentTurns: TurnRecord[];
  isSending: boolean;
  /** Returns what went wrong, or null. */
  onSendGoal: (goal: string, mode?: ChatMode, file?: ChatFile, until?: GoalTerms) => Promise<string | null>;
  onStopGoal?: () => Promise<string | null>;
  /** Approves the draft plan, or leaves plan mode. Returns what went wrong, if anything. */
  onPlan?: (action: 'start' | 'stop') => Promise<string | null>;
  onAnswerCard: (cardId: string, answer: string) => Promise<void>;
  onSetReviewMode: (mode: ReviewMode) => void;
  onPause: () => void;
  onResume: () => void;
  onWaiveReviews?: () => void;
  onCancelTurn?: (turnId: string) => Promise<void>;
  onSetMinTier: (cardId: string, tier: Tier | null) => Promise<void>;
  onMergeWorktree: (sessionId: string) => Promise<any>;
  onPushWorktree: (sessionId: string) => Promise<any>;
  onDiscardWorktree: (sessionId: string) => Promise<any>;
  onOpenNewSession: () => void;
  /** What the files panel shows; it takes the board's place while it is open. */
  filesView?: FilesView | null;
  onFilesView?: (view: FilesView | null) => void;
  /** A file to put into the message being written, such as terminal output. */
  draft?: ChatFile | null;
  onDraftTaken?: () => void;
  comments?: ReviewComment[];
  onComments?: (comments: ReviewComment[]) => void;
  onSendComments?: () => Promise<string | null>;
}

type BranchAction = 'merge' | 'push' | 'discard';

/**
 * What the user can do with the session's branch. Merging and pushing are offered while there is
 * something to merge or push. After that a line says it is done, until the branch gets new commits.
 */
export const BranchActions: React.FC<{
  summary: WorktreeDiffSummary;
  /** Null until Git has been asked. */
  state: BranchState | null;
  busy: BranchAction | null;
  onRun: (action: BranchAction) => void;
}> = ({ summary, state, busy, onRun }) => {
  const base = state?.base ?? summary.baseBranch;
  const done = 'flex items-center gap-1.5 px-1.5 py-1.5 text-moss-600 font-medium';
  return (
    <>
      {state?.mergedInto ? (
        <span className={done}>
          <Check className="w-3.5 h-3.5" /> {summary.changedFilesCount > 0 ? `Merged into ${state.mergedInto}` : 'Nothing to merge'}
        </span>
      ) : (
        <button
          onClick={() => onRun('merge')}
          disabled={busy !== null}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-jade-400 hover:bg-jade-500 text-ink-25 font-medium disabled:opacity-50 transition-colors"
        >
          <GitMerge className="w-3.5 h-3.5" /> {busy === 'merge' ? 'Merging…' : `Merge into ${base}`}
        </button>
      )}
      {state?.remote && (state.pushed ? (
        <span className={done}><Check className="w-3.5 h-3.5" /> Pushed to {state.remote}</span>
      ) : (
        <button
          onClick={() => onRun('push')}
          disabled={busy !== null}
          title={`Push ${summary.branch} to ${state.remote}`}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-ink-0 shadow-soft text-ink-700 hover:text-ink-900 font-medium disabled:opacity-50 transition-colors"
        >
          <Upload className="w-3.5 h-3.5" /> {busy === 'push' ? 'Pushing…' : `Push branch to ${state.remote}`}
        </button>
      ))}
    </>
  );
};

/** The finished work, and what the user can do with it. */
const DiffCard: React.FC<{
  session: Session;
  summary: WorktreeDiffSummary;
  /** Changes when the branch may have. */
  version: string;
  onMerge: (sessionId: string) => Promise<any>;
  onPush: (sessionId: string) => Promise<any>;
  onDiscard: (sessionId: string) => Promise<any>;
  onReview?: () => void;
  /** Only the newest result has actions: they are about the branch, which older ones share. */
  isLatest: boolean;
}> = ({ session, summary, version, onMerge, onPush, onDiscard, onReview, isLatest }) => {
  const [busy, setBusy] = useState<BranchAction | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [branch, setBranch] = useState<BranchState | null>(null);
  const [artifacts, setArtifacts] = useState<MessageArtifact[]>([]);
  const asked = useRef(0);

  const loadBranch = async () => {
    const ask = ++asked.current;
    const state = await fetch(`/api/v1/sessions/${session.id}/worktree/branch`).then(r => (r.ok ? r.json() : null)).catch(() => null);
    if (ask === asked.current) setBranch(state);
  };

  // The user may also merge or push in a terminal, so Git is asked again when they come back.
  useEffect(() => {
    if (!isLatest) return;
    loadBranch();
    window.addEventListener('focus', loadBranch);
    return () => {
      asked.current++;
      window.removeEventListener('focus', loadBranch);
    };
  }, [session.id, version, isLatest]);

  useEffect(() => {
    fetch(`/api/v1/sessions/${session.id}/worktree/artifacts`)
      .then(r => r.json())
      .then(d => setArtifacts((d.artifacts || []).filter((a: MessageArtifact) => a.type !== 'other')))
      .catch(() => {});
  }, [session.id]);

  const run = async (action: BranchAction) => {
    setBusy(action);
    setResult(null);
    try {
      const res = await { merge: onMerge, push: onPush, discard: onDiscard }[action](session.id);
      await loadBranch();
      // A merge or push that worked shows in the place of its button.
      if (!res?.success || action === 'discard') setResult({ ok: !!res?.success, text: res?.message || res?.error || (res?.success ? 'Done.' : 'Failed.') });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="mt-3 rounded-xl bg-ink-0 shadow-soft overflow-hidden">
      <div className="px-3.5 py-2.5 flex items-center gap-2 text-[11.5px] font-mono">
        <FileCode className="w-3.5 h-3.5 text-ink-400 flex-shrink-0" />
        <span className="text-ink-700 truncate">{summary.branch}</span>
        <span className="ml-auto px-1.5 rounded bg-moss-100 text-moss-700">+{summary.totalAdditions}</span>
        <span className={`px-1.5 rounded ${summary.totalDeletions > 0 ? 'bg-rose-100 text-rose-700' : 'bg-ink-100 text-ink-500'}`}>-{summary.totalDeletions}</span>
        <span className="text-ink-400 font-sans">{summary.changedFilesCount} file(s)</span>
      </div>
      {summary.files.length > 0 && (
        <div className="max-h-40 overflow-y-auto px-3.5 pb-2 text-[11px] font-mono">
          {summary.files.map(f => (
            <div key={f.file} className="flex items-center justify-between gap-2 py-0.5">
              <span className="text-ink-600 truncate">{f.file}</span>
              <span className="flex-shrink-0">
                <span className="text-moss-600">+{f.additions}</span> <span className="text-rose-500">-{f.deletions}</span>
              </span>
            </div>
          ))}
        </div>
      )}
      {artifacts.length > 0 && (
        <div className="px-3.5 py-2 border-t border-ink-100">
          <ArtifactPreview artifacts={artifacts} />
        </div>
      )}
      {isLatest && <div className="px-3.5 py-2.5 bg-ink-50 flex flex-wrap items-center gap-2 text-xs">
        {onReview && (
          <button onClick={onReview} className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-ink-0 shadow-soft text-ink-700 hover:text-ink-900 font-medium">
            <FileCode className="w-3.5 h-3.5" /> View changes
          </button>
        )}
        <BranchActions summary={summary} state={branch} busy={busy} onRun={run} />
        <button
          onClick={() => run('discard')}
          disabled={busy !== null}
          title="Throw away uncommitted changes in the session worktree"
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-ink-500 hover:text-ink-800 hover:bg-ink-100 disabled:opacity-50 transition-colors"
        >
          <Trash2 className="w-3.5 h-3.5" /> Discard uncommitted
        </button>
        {result && <span role="status" className={`min-w-0 break-words whitespace-pre-wrap ${result.ok ? 'text-moss-600' : 'text-rose-600'}`}>{result.text}</span>}
      </div>}
    </div>
  );
};

const KIND_ICON: Partial<Record<NonNullable<GoalChatMessage['kind']>, React.ReactNode>> = {
  question: <HelpCircle className="w-3.5 h-3.5 text-butter-600" />,
  paused: <PauseCircle className="w-3.5 h-3.5 text-butter-600" />,
  plan: <Lightbulb className="w-3.5 h-3.5 text-jade-500" />,
  completed: <CheckCircle2 className="w-3.5 h-3.5 text-moss-500" />,
  error: <AlertCircle className="w-3.5 h-3.5 text-rose-500" />
};

const MODES: Array<{ id: ChatMode; label: string; hint: string }> = [
  { id: 'build', label: 'Build', hint: 'The team starts on it now. Send a task, or a finished plan.' },
  { id: 'plan', label: 'Plan', hint: 'Think it through with your strongest workers first. Nothing is built until you approve.' },
  { id: 'goal', label: 'Goal', hint: 'The team keeps trying, round after round, until the checks you give pass.' },
  { id: 'ask', label: 'Ask', hint: 'Get an answer: a review, an explanation, a summary. No files are changed.' }
];

const MAX_FILE_BYTES = 1_000_000;

/** Marks how wide the element is, for the `wide:` and `roomy:` classes in it. */
function measureRoom(element: HTMLElement | null) {
  if (!element) return;
  const mark = () => {
    const width = element.offsetWidth;
    element.dataset.room = `${width >= 720 ? 'wide' : ''} ${width >= 1024 ? 'roomy' : ''}`.trim();
  };
  mark();
  const observer = new ResizeObserver(mark);
  observer.observe(element);
  return () => observer.disconnect();
}

/** What can be tagged: each worker, then the groups. A group is no use with one worker. */
function tagChoices(session: Session, team: Taggable[]): Array<{ tag: string; hint: string }> {
  return [
    ...team.map(({ id }) => ({ tag: id, hint: session.agents[id].config.model })),
    ...(team.length > 1 ? groupTags(team).map(g => ({ tag: g.tag, hint: g.tag === 'ALL' ? `all ${g.ids.length} workers` : g.ids.map(id => `@${id}`).join(', ') })) : [])
  ];
}

export const GoalChat: React.FC<GoalChatProps> = ({
  currentSession,
  messages,
  board,
  log,
  runningTurns,
  recentTurns,
  isSending,
  onSendGoal,
  onStopGoal,
  onPlan,
  onAnswerCard,
  onSetReviewMode,
  onPause,
  onResume,
  onWaiveReviews,
  onCancelTurn,
  onSetMinTier,
  onMergeWorktree,
  onPushWorktree,
  onDiscardWorktree,
  onOpenNewSession,
  filesView,
  onFilesView,
  draft,
  onDraftTaken,
  comments,
  onComments,
  onSendComments
}) => {
  const [input, setInput] = useState('');
  /** The part of a worker's name typed after an @, while the list of workers is open. */
  const [tagging, setTagging] = useState<string | null>(null);
  const [choice, setChoice] = useState(0);
  const [chosenMode, setMode] = useState<ChatMode>('build');
  const [file, setFile] = useState<ChatFile | null>(null);
  const [terms, setTerms] = useState<TermsDraft>(EMPTY_TERMS);
  const [notice, setNotice] = useState('');
  const [dropping, setDropping] = useState(false);
  const [deciding, setDeciding] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [narrowTab, setNarrowTab] = useState<'chat' | 'board'>('chat');
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setMode('build');
    setFile(null);
    setTerms(EMPTY_TERMS);
    setNotice('');
  }, [currentSession?.id]);

  useEffect(() => {
    if (!draft) return;
    setNotice(file ? `${draft.name} replaced ${file.name}; a message takes one file.` : '');
    setFile(draft);
    onDraftTaken?.();
    setNarrowTab('chat');
    // The panel it came from gives up the focus first.
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [draft]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, runningTurns.length]);

  if (!currentSession) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-4 text-center px-6 bg-ink-25">
        <Logo size={72} />
        <div>
          <div className="text-base font-semibold text-ink-900">No session yet</div>
          <p className="text-[13px] text-ink-500 max-w-sm mt-1.5 leading-relaxed">
            A session is an isolated git worktree and a team of agent workers. Create one, then state a goal and the team plans and works it on a shared board.
          </p>
        </div>
        <button onClick={onOpenNewSession} className="px-4 py-2 rounded-xl bg-jade-400 hover:bg-jade-500 text-ink-25 text-xs font-medium transition-colors">
          New session
        </button>
      </div>
    );
  }

  const status = board?.goal.status || 'idle';
  const waiting = board ? board.order.map(id => board.cards[id]).filter(c => c?.state === 'needs_user') : [];
  const team = Object.entries(currentSession.agents).map(([id, a]) => ({ id, tier: a.config.tier || DEFAULT_TIER }));
  const suggestions = tagging === null ? [] : tagChoices(currentSession, team).filter(c => c.tag.toLowerCase().startsWith(tagging.toLowerCase()));
  const talk = board?.brainstorm;
  const underWay = status === 'running' || status === 'paused';
  const mode = (chosenMode === 'plan' && underWay) || (chosenMode === 'goal' && (underWay || talk)) ? 'build' : chosenMode;
  const lastPlan = messages.filter(m => m.kind === 'plan').at(-1);
  const lastResult = messages.filter(m => m.kind === 'completed' && m.diffSummary).at(-1);
  /** Cards that finish are what adds commits to the session's branch. */
  const branchVersion = `${lastResult?.id}:${Object.values(board?.cards ?? {}).filter(c => c.state === 'done').length}`;

  const attach = async (picked: File | undefined) => {
    if (!picked) return;
    setNotice('');
    if (picked.size > MAX_FILE_BYTES) return setNotice(`${picked.name} is larger than 1 MB.`);
    const text = await picked.text();
    if (text.includes('\0')) return setNotice(`${picked.name} is not a text file.`);
    if (!text.trim()) return setNotice(`${picked.name} is empty.`);
    setFile({ name: picked.name, text });
    inputRef.current?.focus();
  };

  const decide = async (action: 'start' | 'stop') => {
    if (!onPlan) return;
    setDeciding(true);
    setNotice((await onPlan(action)) || '');
    setDeciding(false);
    setMode('build');
  };

  const edit = (text: string, caret: number) => {
    setInput(text);
    setTagging(text.slice(0, caret).match(/(?:^|\s)@([\w-]*)$/)?.[1] ?? null);
    setChoice(0);
  };

  const complete = (id: string) => {
    const caret = inputRef.current?.selectionStart ?? input.length;
    const before = `${input.slice(0, caret).replace(/@[\w-]*$/, '')}@${id} `;
    setInput(before + input.slice(caret).trimStart());
    setTagging(null);
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.setSelectionRange(before.length, before.length);
    });
  };

  const placeholder =
    mode === 'ask'
      ? 'Ask for a review, an explanation, a summary…'
      : talk
      ? 'Answer the planners, or say what to change…'
      : mode === 'plan'
      ? 'What do you want to think through?'
      : mode === 'goal'
      ? 'What should be true in the end?'
      : status === 'idle' || status === 'completed'
      ? 'A task, or @ a worker to chat…'
      : waiting.length === 1
      ? `Answer the team's question on ${waiting[0].id}…`
      : status === 'paused'
      ? 'Type "resume", or add a request for the team…'
      : 'A new card, or @ a worker to chat…';

  const send = async () => {
    const text = input.trim();
    if ((!text && !file) || isSending) return;
    if (mode === 'goal') {
      // The checks may be refused; what was typed stays until they are not.
      const problem = await onSendGoal(text, mode, file || undefined, toTerms(terms));
      setNotice(problem || '');
      if (problem) return;
      setTerms(EMPTY_TERMS);
      setMode('build');
    } else {
      void onSendGoal(text, mode, file || undefined).then(problem => problem && setNotice(problem));
    }
    setInput('');
    setFile(null);
    setNotice('');
    // Planning goes on by itself, and a single question should not turn the next goal into one.
    if (mode === 'ask') setMode('build');
    setTagging(null);
  };

  const chat = (
    <div
      className="relative flex-1 flex flex-col min-w-0 min-h-0"
      onDragOver={e => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setDropping(true);
      }}
      onDragLeave={e => !e.currentTarget.contains(e.relatedTarget as Node) && setDropping(false)}
      onDrop={e => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setDropping(false);
        void attach(e.dataTransfer.files[0]);
      }}
    >
      {dropping && (
        <div className="absolute inset-2 z-20 rounded-2xl border-2 border-dashed border-jade-300 bg-jade-50/90 flex items-center justify-center text-[13px] text-jade-700 pointer-events-none">
          Drop a plan or another text file
        </div>
      )}
      <div className="flex-1 overflow-y-auto px-4 sm:px-5 py-5 space-y-3.5 select-text">
        {messages.length === 0 && (
          <div className="rounded-2xl bg-jade-50 px-4 py-3.5 text-[12.5px] text-ink-600 leading-relaxed">
            <p className="font-medium text-ink-800 mb-1">How do you want to start?</p>
            <ul className="mb-2 space-y-0.5">
              {MODES.map(m => (
                <li key={m.id}><span className="font-medium text-ink-800">{m.label}.</span> {m.hint}</li>
              ))}
            </ul>
            <p>
              The workers on this session are peers. They break the goal into cards, claim cards, hand work to each other, and change the plan when
              something does not go as expected. You see every change, and they ask you when only you can decide.
            </p>
          </div>
        )}
        {messages.map(msg =>
          msg.sender === 'user' ? (
            <div key={msg.id} className="flex justify-end">
              <div className="max-w-[85%] min-w-0 px-3.5 py-2.5 rounded-2xl rounded-br-md bg-jade-100 text-ink-900 text-[12.5px] max-h-96 overflow-y-auto"><MarkdownContent content={msg.content} /></div>
            </div>
          ) : (
            <div key={msg.id} className="max-w-[94%]">
              <div
                className={`px-3.5 py-2.5 rounded-2xl rounded-bl-md text-xs ${
                  msg.kind === 'question'
                    ? 'bg-butter-50 ring-1 ring-butter-200'
                    : msg.kind === 'plan'
                    ? 'bg-jade-50 ring-1 ring-jade-200'
                    : msg.kind === 'completed'
                    ? 'bg-moss-50'
                    : msg.kind === 'paused' || msg.kind === 'error'
                    ? 'bg-rose-50'
                    : 'bg-ink-0 shadow-soft'
                }`}
              >
                {msg.sender === 'agent' && msg.peer && (
                  <span className={`inline-block mb-1.5 px-1.5 rounded text-[11px] font-medium ${peerTint(msg.peer)}`}>@{msg.peer}</span>
                )}
                <div className="flex items-start gap-2">
                  {msg.kind && KIND_ICON[msg.kind] && <span className="mt-0.5 flex-shrink-0">{KIND_ICON[msg.kind]}</span>}
                  <div className="min-w-0 text-ink-800">
                    <MarkdownContent content={msg.content} />
                  </div>
                </div>
                {msg.kind === 'plan' && msg.id === lastPlan?.id && talk?.plan && onFilesView && (
                  <div className="mt-2.5">
                  <button onClick={() => onFilesView({ tab: 'plan' })} className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-ink-0 shadow-soft text-ink-700 hover:text-ink-900 text-xs font-medium">
                    <FileCode className="w-3.5 h-3.5" /> Read the plan
                  </button>
                  </div>
                )}
                {msg.kind === 'completed' && msg.diffSummary && (
                  <DiffCard
                    session={currentSession}
                    summary={msg.diffSummary}
                    version={branchVersion}
                    isLatest={msg.id === lastResult?.id}
                    onMerge={onMergeWorktree}
                    onPush={onPushWorktree}
                    onDiscard={onDiscardWorktree}
                    onReview={onFilesView && (() => onFilesView({ tab: 'branch' }))}
                  />
                )}
              </div>
            </div>
          )
        )}
        {runningTurns.map(turn => <TurnStatus key={turn.id} turn={turn} onCancel={onCancelTurn} />)}
        <div ref={endRef} />
      </div>

      <div className="px-3 sm:px-4 pt-1 pb-[max(1rem,env(safe-area-inset-bottom))] flex-shrink-0">
        {suggestions.length > 0 && (
          <div role="listbox" aria-label="Workers" className="mb-1.5 rounded-xl bg-ink-0 shadow-soft ring-1 ring-ink-100 p-1 max-h-48 overflow-y-auto">
            {suggestions.map(({ tag, hint }, i) => (
              <button
                key={tag}
                ref={el => { if (i === choice) el?.scrollIntoView({ block: 'nearest' }); }}
                role="option"
                aria-selected={i === choice}
                onMouseDown={e => e.preventDefault()}
                onClick={() => complete(tag)}
                className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left text-[12px] ${i === choice ? 'bg-jade-100 text-jade-700' : 'text-ink-700 hover:bg-ink-50'}`}
              >
                @{tag} <span className="text-[11px] text-ink-400 truncate">{hint}</span>
              </button>
            ))}
          </div>
        )}
        {talk && (
          <div className="mb-1.5 flex flex-wrap items-center gap-2 rounded-xl bg-jade-50 px-3 py-2 text-[11.5px] text-ink-700">
            <Lightbulb className="w-3.5 h-3.5 text-jade-500" />
            <span className="mr-auto">Planning{talk.plan ? ` · draft ${talk.plan.revision}${talk.plan.questions.length > 0 ? `, ${talk.plan.questions.length} open question${talk.plan.questions.length === 1 ? '' : 's'}` : ''}` : ''}</span>
            {talk.plan && onFilesView && <button onClick={() => onFilesView({ tab: 'plan' })} className="text-jade-700 hover:underline">Read</button>}
            {onPlan && <button onClick={() => decide('stop')} disabled={deciding} className="text-ink-500 hover:text-ink-800">Stop planning</button>}
            {talk.plan && onPlan && (
              <button
                onClick={() => decide('start')}
                disabled={deciding}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-jade-700 text-xs font-medium disabled:opacity-50 ${talk.plan.questions.length > 0 ? 'bg-ink-0 shadow-soft' : 'bg-jade-200 hover:bg-jade-300'}`}
              >
                <Rocket className="w-3.5 h-3.5" /> {talk.plan.questions.length > 0 ? 'Start anyway' : 'Start implementing'}
              </button>
            )}
          </div>
        )}
        {status === 'running' && board?.goal.waitingForReview && onWaiveReviews && (
          <div className="mb-1.5 flex flex-wrap items-center gap-2 rounded-xl bg-butter-50 px-3 py-2 text-[11.5px] text-butter-700">
            <span className="mr-auto">Finished work is waiting for a reviewer</span>
            <button onClick={onWaiveReviews} className="px-3 py-1.5 rounded-lg bg-ink-0 shadow-soft font-medium">Merge without review</button>
          </div>
        )}
        {mode === 'goal' && <GoalTermsForm value={terms} onChange={setTerms} />}
        {notice && <div role="alert" className="mb-1.5 px-1 text-[11.5px] text-rose-600">{notice}</div>}
        {file && (
          <div className="mb-1.5 inline-flex max-w-full items-center gap-1.5 rounded-lg bg-ink-100 px-2 py-1 text-[11.5px] text-ink-700">
            <FileCode className="w-3.5 h-3.5 flex-shrink-0" /> <span className="truncate">{file.name}</span>
            <button onClick={() => setFile(null)} aria-label={`Remove ${file.name}`} className="text-ink-400 hover:text-ink-800"><X className="w-3 h-3" /></button>
          </div>
        )}
        <div role="group" aria-label="What to do with the message" className="mb-1.5 flex items-center gap-1">
          {MODES.filter(m => !talk || !['build', 'goal'].includes(m.id)).filter(m => !underWay || !['plan', 'goal'].includes(m.id)).map(m => {
            const on = m.id === (talk && mode === 'build' ? 'plan' : mode);
            return (
              <button key={m.id} onClick={() => setMode(m.id)} aria-pressed={on} title={m.hint} className={`px-2.5 py-1 rounded text-[11.5px] ${on ? 'bg-jade-100 text-jade-700 font-medium' : 'text-ink-500 hover:text-ink-800'}`}>
                {m.label}
              </button>
            );
          })}
          <button onClick={() => fileRef.current?.click()} aria-label="Attach a text file" title="Attach a plan or another text file" className="ml-auto p-1.5 rounded-lg text-ink-400 hover:text-ink-800 hover:bg-ink-100">
            <Paperclip className="w-3.5 h-3.5" />
          </button>
          <input ref={fileRef} type="file" className="hidden" onChange={e => { void attach(e.target.files?.[0]); e.target.value = ''; }} />
        </div>
        <div className="flex items-end gap-2 bg-ink-0 rounded-2xl px-3.5 py-2.5 shadow-soft ring-1 ring-ink-100 focus-within:ring-jade-300 transition-shadow">
          <textarea
            ref={inputRef}
            value={input}
            onChange={e => edit(e.target.value, e.target.selectionStart)}
            onBlur={() => setTagging(null)}
            onKeyDown={e => {
              if (suggestions.length > 0) {
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault();
                  setChoice((choice + (e.key === 'ArrowDown' ? 1 : suggestions.length - 1)) % suggestions.length);
                  return;
                }
                if (e.key === 'Enter' || e.key === 'Tab') {
                  e.preventDefault();
                  complete(suggestions[choice].tag);
                  return;
                }
                if (e.key === 'Escape') {
                  setTagging(null);
                  return;
                }
              }
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                send();
              }
            }}
            rows={Math.min(6, Math.max(1, input.split('\n').length))}
            placeholder={placeholder}
            className="flex-1 bg-transparent text-[12.5px] text-ink-900 placeholder-ink-400 focus:outline-none resize-none py-1"
          />
          <button
            onClick={send}
            disabled={(!input.trim() && !file) || isSending}
            title="Send"
            className="p-2 rounded-xl bg-jade-400 hover:bg-jade-500 text-ink-25 disabled:opacity-40 transition-colors"
          >
            <Send className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );

  const boardPanel = (
    <BoardView
      board={board}
      log={log}
      runningTurns={runningTurns}
      recentTurns={recentTurns}
      onAnswer={onAnswerCard}
      onSetReviewMode={onSetReviewMode}
      onPause={onPause}
      onResume={onResume}
      onStopGoal={onStopGoal}
      onWaiveReviews={onWaiveReviews}
      onCancelTurn={onCancelTurn}
      onSetMinTier={onSetMinTier}
      onViewTurn={onFilesView && (turnId => onFilesView({ tab: 'turn', turnId }))}
    />
  );

  const showTab = (tab: 'chat' | 'board') => {
    setNarrowTab(tab);
    onFilesView?.(null);
  };
  const files = !!filesView && !!onFilesView;

  return (
    <div ref={measureRoom} className="flex-1 flex flex-col min-h-0">
      {/* Narrow screens: one panel at a time */}
      <div className="wide:hidden flex items-center gap-1 px-4 py-2 border-b border-ink-100 text-[11.5px] flex-shrink-0">
        <button onClick={() => showTab('chat')} className={`flex items-center gap-1 px-2.5 py-1 rounded ${!files && narrowTab === 'chat' ? 'bg-jade-100 text-jade-700' : 'text-ink-500'}`}>
          <MessageSquare className="w-3 h-3" /> Chat
        </button>
        <button onClick={() => showTab('board')} className={`flex items-center gap-1 px-2.5 py-1 rounded ${!files && narrowTab === 'board' ? 'bg-jade-100 text-jade-700' : 'text-ink-500'}`}>
          <LayoutGrid className="w-3 h-3" /> Board{waiting.length > 0 ? ` (${waiting.length} need you)` : ''}
        </button>
      </div>
      <div className="flex-1 flex min-h-0">
        <div className={`${!files && narrowTab === 'chat' ? 'flex' : 'hidden'} wide:flex flex-col min-h-0 w-full wide:w-[38%] wide:max-w-lg wide:border-r border-ink-100 bg-ink-25`}>{chat}</div>
        {/* Hidden rather than removed, so the board keeps its tab and open card. */}
        <div className={`${files ? 'hidden' : `${narrowTab === 'board' ? 'block' : 'hidden'} wide:block`} flex-1 min-w-0 min-h-0`}>{boardPanel}</div>
        {files && (
          <div className="flex-1 min-w-0 min-h-0">
            <FilesPanel
              key={currentSession.id}
              sessionId={currentSession.id}
              baseBranch={currentSession.worktree?.baseBranch || 'main'}
              continued={currentSession.worktree?.startCommit ? { branch: currentSession.worktree.branch, startCommit: currentSession.worktree.startCommit } : undefined}
              recentTurns={recentTurns}
              plan={talk?.plan}
              view={filesView}
              onView={onFilesView}
              onClose={() => onFilesView(null)}
              comments={comments}
              onComments={onComments}
              onSendComments={onSendComments}
            />
          </div>
        )}
      </div>
    </div>
  );
};
