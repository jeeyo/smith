import React, { useEffect, useState } from 'react';
import { AlertTriangle, Loader2 } from 'lucide-react';
import { TurnRecord } from '../../shared/board.ts';

/** Silence this long is worth a look. A local model may need over a minute just to read its prompt. */
const QUIET_MS = 2 * 60_000;

const span = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
};

const PURPOSE: Record<string, string> = { planning: 'thinking about the plan', message: 'answering you' };

export function describeTurn(turn: TurnRecord, now: number): { purpose: string; detail: string; worrying: boolean } {
  const { activity } = turn;
  const quiet = now - (activity?.at ?? turn.startedAt);
  const silent = quiet >= QUIET_MS;
  const last = activity?.text;
  return {
    purpose: `${PURPOSE[turn.reason] || `working on ${turn.cardId || 'the board'}`} · ${span(now - turn.startedAt)}`,
    detail: silent ? `No sign of life for ${span(quiet)}. ${last ? `Last: ${last}` : 'Its model has not answered yet.'}` : last || 'Waiting for the model',
    worrying: silent || !!activity?.problem
  };
}

/** What a running turn is doing now, and whether it seems stuck. */
export const TurnStatus: React.FC<{ turn: TurnRecord; onCancel?: (turnId: string) => Promise<void> }> = ({ turn, onCancel }) => {
  const [cancelling, setCancelling] = useState(false);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  // The clock may be a second behind an activity that has just arrived.
  const { purpose, detail, worrying } = describeTurn(turn, Math.max(now, turn.activity?.at ?? 0));
  return (
    <div className="flex items-start gap-1.5 text-[11.5px] text-ink-500 min-w-0">
      {worrying ? <AlertTriangle className="w-3 h-3 mt-0.5 flex-shrink-0 text-butter-700" /> : <Loader2 className="w-3 h-3 mt-0.5 flex-shrink-0 animate-spin" />}
      <div className="min-w-0 flex-1">
        <div>@{turn.peer} is {purpose}</div>
        <div className={`break-words ${worrying ? 'text-butter-700' : 'text-ink-400'}`}>{detail}</div>
      </div>
      {onCancel && (
        <button
          onClick={() => {
            setCancelling(true);
            // The turn leaves the list once it has ended; if it could not be cancelled, the button is back.
            void onCancel(turn.id).finally(() => setCancelling(false));
          }}
          disabled={cancelling}
          aria-label={`Cancel what @${turn.peer} is doing`}
          title={turn.cardId ? 'Cancel this turn. The work so far is kept, and the card waits for your answer.' : 'Cancel this turn'}
          className="flex-shrink-0 px-2 py-0.5 rounded text-ink-500 hover:text-ink-800 hover:bg-ink-100 disabled:opacity-50"
        >
          Cancel
        </button>
      )}
    </div>
  );
};
