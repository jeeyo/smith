import React from 'react';
import { GOAL_DEFAULTS, GOAL_MOST, GoalTerms } from '../../shared/board.ts';

/** What was typed; made into terms when it is sent. */
export interface TermsDraft {
  checks: string;
  protect: string;
  rounds: string;
  minutes: string;
}

export const EMPTY_TERMS: TermsDraft = { checks: '', protect: '', rounds: String(GOAL_DEFAULTS.rounds), minutes: String(GOAL_DEFAULTS.minutes) };

export const toTerms = (draft: TermsDraft): GoalTerms => ({
  checks: draft.checks.split('\n').map(c => c.trim()).filter(Boolean),
  protect: draft.protect.split(/[\n,]/).map(p => p.trim()).filter(Boolean),
  rounds: Number(draft.rounds),
  minutes: Number(draft.minutes)
});

const field = 'bg-ink-0 shadow-soft rounded-lg px-2.5 py-1.5 text-[11.5px] text-ink-900 placeholder-ink-400 focus:outline-none focus:ring-1 focus:ring-jade-300 max-md:!text-[16px]';

export const GoalTermsForm: React.FC<{ value: TermsDraft; onChange: (draft: TermsDraft) => void }> = ({ value, onChange }) => {
  const set = (key: keyof TermsDraft) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange({ ...value, [key]: e.target.value });
  return (
    <div className="mb-1.5 rounded-xl bg-jade-50 px-3 py-2.5 space-y-2 text-[11.5px] text-ink-700">
      <label className="block">
        <span className="font-medium text-ink-800">Done when these succeed</span>
        <textarea value={value.checks} onChange={set('checks')} rows={Math.min(5, Math.max(2, value.checks.split('\n').length))} placeholder={'npm ci\nnpm test'} spellCheck={false} aria-describedby="checks-hint" className={`${field} mt-1 block w-full font-mono resize-none`} />
      </label>
      <p id="checks-hint" className="text-[11px] text-ink-500 leading-snug">One command per line. Smith runs them itself after every round, in a clean checkout, so begin with the install command if they need one.</p>
      <label className="block">
        <span className="font-medium text-ink-800">Don't touch</span> <span className="text-ink-500">(optional)</span>
        <input value={value.protect} onChange={set('protect')} placeholder="tests/**, vitest.config.ts" spellCheck={false} title="Files no worker may change. Protect what decides whether the checks pass." className={`${field} mt-1 block w-full font-mono`} />
      </label>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="font-medium text-ink-800">Ask me after</span>
        <input type="number" min={1} max={GOAL_MOST.rounds} value={value.rounds} onChange={set('rounds')} aria-label="Rounds" className={`${field} !px-2 w-12`} /> rounds or
        <input type="number" min={1} max={GOAL_MOST.minutes} value={value.minutes} onChange={set('minutes')} aria-label="Minutes" className={`${field} !px-2 w-14`} /> minutes
      </div>
    </div>
  );
};
