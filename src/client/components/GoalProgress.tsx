import React, { useEffect, useState } from 'react';
import { CheckCircle2, ChevronDown, Circle, Loader2, Lock, XCircle } from 'lucide-react';
import type { BoardData, Pursuit, Round } from '../../shared/board.ts';

const minutes = (ms: number) => (ms >= 60 * 60_000 ? `${Math.floor(ms / 3_600_000)} h ${Math.floor((ms % 3_600_000) / 60_000)} min` : `${Math.max(0, Math.ceil(ms / 60_000))} min`);

/** What a round tried, in the words of whoever planned it. */
function triedIn(board: BoardData, round: Round): string {
  if (round.n === 0) return 'Before any work';
  return round.request ? `You asked: ${round.request}` : board.cards[round.planCardId || '']?.result?.summary || 'Being planned';
}

/** The checks of a goal in Goal mode, how they stand, and what each round tried. */
export const GoalProgress: React.FC<{ board: BoardData; pursuit: Pursuit; onStop?: () => Promise<string | null> }> = ({ board, pursuit, onStop }) => {
  const [open, setOpen] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [problem, setProblem] = useState('');
  const [now, setNow] = useState(Date.now());
  const ticking = pursuit.runningSince !== undefined;
  useEffect(() => {
    setNow(Date.now());
    if (!ticking) return;
    const timer = setInterval(() => setNow(Date.now()), 10_000);
    return () => clearInterval(timer);
  }, [ticking, pursuit.runningSince]);

  const round = pursuit.history.at(-1)!;
  const checked = pursuit.history.filter(r => r.results).at(-1);
  const left = pursuit.msLeft - (ticking ? Math.max(0, now - pursuit.runningSince!) : 0);
  const paused = board.goal.status === 'paused';
  const ended = board.goal.status === 'completed';

  const stop = async () => {
    setStopping(true);
    setProblem((await onStop!()) || '');
    setStopping(false);
  };

  return (
    <section aria-label="Goal progress" className="rounded-xl bg-ink-0 shadow-soft px-3 py-2.5 text-[11.5px] text-ink-700">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-medium text-ink-900">{round.n === 0 ? 'First check' : `Round ${round.n}`}</span>
        {!ended && (
          <span className="text-ink-400">
            {Math.max(0, pursuit.roundsLeft)} more round{pursuit.roundsLeft === 1 ? '' : 's'} · {minutes(left)} left
          </span>
        )}
        {pursuit.checkingSince !== undefined && (
          <span className="flex items-center gap-1.5 text-sky-700"><Loader2 className="w-3 h-3 animate-spin" /> Running the checks</span>
        )}
        <button onClick={() => setOpen(!open)} aria-expanded={open} className="ml-auto flex items-center gap-1 text-ink-500 hover:text-ink-800">
          {open ? 'Hide rounds' : 'Show rounds'} <ChevronDown className={`w-3 h-3 transition-transform ${open ? 'rotate-180' : ''}`} />
        </button>
        {paused && onStop && (
          <button onClick={stop} disabled={stopping} title="End the goal and keep what is finished" className="px-2.5 py-1 rounded-lg bg-ink-100 text-ink-700 hover:text-ink-900 disabled:opacity-50">Stop here</button>
        )}
      </div>
      {problem && <div role="alert" className="mt-1.5 text-rose-600">{problem}</div>}

      <ul className="mt-2 space-y-1">
        {pursuit.checks.map(command => {
          const result = checked?.results!.find(r => r.command === command);
          return (
            <li key={command}>
              <div className="flex items-center gap-1.5">
                {!result ? (
                  <Circle aria-label="Not run yet" className="w-3.5 h-3.5 flex-shrink-0 text-ink-300" />
                ) : result.passed ? (
                  <CheckCircle2 aria-label="Passes" className="w-3.5 h-3.5 flex-shrink-0 text-moss-500" />
                ) : (
                  <XCircle aria-label="Fails" className="w-3.5 h-3.5 flex-shrink-0 text-rose-500" />
                )}
                <code className="font-mono truncate" title={command}>{command}</code>
                {result && <span className="ml-auto flex-shrink-0 text-[10px] text-ink-400">{result.passed ? '' : result.exitCode === undefined ? 'took too long · ' : `exit ${result.exitCode} · `}{result.seconds}s</span>}
              </div>
              {open && result && !result.passed && result.output && (
                <pre className="mt-1 ml-5 max-h-40 overflow-auto rounded bg-ink-50 p-2 text-[10.5px] text-ink-600 whitespace-pre-wrap select-text">{result.output}</pre>
              )}
            </li>
          );
        })}
      </ul>
      {pursuit.protect.length > 0 && (
        <div className="mt-1.5 flex items-center gap-1.5 text-ink-400"><Lock className="w-3 h-3 flex-shrink-0" /> <span className="font-mono truncate">{pursuit.protect.join(', ')}</span></div>
      )}

      {open && (
        <ol className="mt-2.5 pt-2.5 border-t border-ink-100 space-y-1.5 max-h-64 overflow-y-auto select-text">
          {pursuit.history.map(r => (
            <li key={r.n} className="flex gap-2 leading-snug">
              <span className="flex-shrink-0 w-6 font-mono text-ink-400">{r.n === 0 ? '–' : r.n}</span>
              <span className="min-w-0 flex-1">{triedIn(board, r)}</span>
              <span className="flex-shrink-0 text-ink-400">{r.results ? `${r.results.filter(x => x.passed).length}/${r.results.length} pass` : ''}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
};
