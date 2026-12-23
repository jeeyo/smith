import React, { useEffect, useState } from 'react';
import { Bookmark, Trash2 } from 'lucide-react';
import type { TeamPreset } from '../../shared/types.ts';

type Draft = Omit<TeamPreset, 'id' | 'name'>;

async function request(url: string, method = 'GET', body?: unknown) {
  const res = await fetch(`/api/v1${url}`, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Could not save the team.');
  return data;
}

const same = (a: Draft, b: Draft) => {
  const picks = (d: Draft) => Object.entries(d.tools).filter(([, t]) => t!.mcpServers.length + t!.skills.length > 0).sort().map(([cli, t]) => [cli, [...t!.mcpServers].sort(), [...t!.skills].sort()]);
  const key = (d: Draft) => JSON.stringify([d.agents.map(w => [w.agentId, w.model, w.tier]), d.reviewMode, picks(d)]);
  return key(a) === key(b);
};

interface TeamPickerProps {
  isOpen: boolean;
  team: TeamPreset | null;
  /** The form as a team; null while it is incomplete or the CLIs are still being asked. */
  draft: Draft | null;
  /** Picks of the chosen team that this repository's CLIs do not have. */
  missing: string[];
  /** `fill` is false when the form already holds the team, because it was just saved. */
  onSelect: (team: TeamPreset | null, fill: boolean) => void;
}

/** Chooses a saved team to fill in the form with, and saves the form as one. */
export const TeamPicker: React.FC<TeamPickerProps> = ({ isOpen, team, draft, missing, onSelect }) => {
  const [teams, setTeams] = useState<TeamPreset[]>([]);
  const [naming, setNaming] = useState<'new' | 'rename' | null>(null);
  const [name, setName] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    setNaming(null); setDeleting(false); setError('');
    request('/teams').then(data => setTeams(data.teams)).catch(err => setError(err.message));
  }, [isOpen]);

  const run = async (work: () => Promise<TeamPreset | null>) => {
    setError('');
    try {
      const saved = await work();
      setTeams((await request('/teams')).teams);
      setNaming(null); setDeleting(false);
      onSelect(saved, false);
    } catch (err: any) { setError(err.message); }
  };
  const saveName = () => run(() => (naming === 'rename' && team ? request(`/teams/${team.id}`, 'PUT', { name }) : request('/teams', 'POST', { name, ...draft })));
  const changed = !!team && !!draft && !same(team, draft);
  const link = 'text-[11px] text-jade-700 hover:underline disabled:text-ink-300 disabled:no-underline';

  return (
    <div>
      <label htmlFor="session-team" className="font-medium text-ink-800 flex items-center gap-1.5 mb-1.5">
        <Bookmark className="w-3.5 h-3.5 text-ink-400" /> Team
      </label>
      <select
        id="session-team"
        value={team?.id || ''}
        onChange={e => { setNaming(null); setDeleting(false); setError(''); onSelect(teams.find(t => t.id === e.target.value) || null, true); }}
        className="w-full bg-ink-50 rounded-xl px-3 py-2 text-xs text-ink-900 focus:outline-none focus:ring-1 focus:ring-jade-300"
      >
        <option value="">{teams.length > 0 ? 'Put one together below' : 'No saved teams yet. Put one together below'}</option>
        {teams.map(t => <option key={t.id} value={t.id}>{t.name} ({t.agents.length} {t.agents.length === 1 ? 'worker' : 'workers'})</option>)}
      </select>

      {naming ? (
        <div className="flex gap-2 mt-2">
          <input
            autoFocus
            value={name}
            maxLength={60}
            onChange={e => setName(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && name.trim()) { e.preventDefault(); saveName(); } }}
            aria-label="Team name"
            placeholder="e.g. Frontend team"
            className="flex-1 min-w-0 bg-ink-50 rounded-xl px-3 py-2 text-xs text-ink-900 placeholder-ink-400 ring-1 ring-ink-200 focus:outline-none focus:ring-jade-300"
          />
          <button type="button" onClick={saveName} disabled={!name.trim()} className="px-3 rounded-xl bg-jade-100 text-jade-700 disabled:opacity-50">{naming === 'rename' ? 'Rename' : 'Save team'}</button>
          <button type="button" onClick={() => setNaming(null)} className="px-2 text-ink-500 hover:text-ink-800">Cancel</button>
        </div>
      ) : deleting && team ? (
        <div className="flex items-center gap-3 mt-2">
          <span className="text-ink-800">Delete the team "{team.name}"? Its sessions stay.</span>
          <button type="button" onClick={() => run(async () => { await request(`/teams/${team.id}`, 'DELETE'); return null; })} className="text-rose-700 font-medium hover:underline">Delete</button>
          <button type="button" onClick={() => setDeleting(false)} className="text-ink-500 hover:text-ink-800">Keep</button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-3 mt-1.5">
          {changed && <button type="button" onClick={() => run(() => request(`/teams/${team!.id}`, 'PUT', draft))} className={link}>Save changes to "{team!.name}"</button>}
          <button type="button" disabled={!draft} onClick={() => { setName(''); setNaming('new'); }} className={link}>Save as a new team</button>
          {team && <button type="button" onClick={() => { setName(team.name); setNaming('rename'); }} className={link}>Rename</button>}
          {team && <button type="button" onClick={() => setDeleting(true)} className="flex items-center gap-1 text-[11px] text-ink-500 hover:text-rose-700"><Trash2 className="w-3 h-3" /> Delete</button>}
        </div>
      )}
      {missing.length > 0 && <p className="text-[11px] text-ink-500 mt-1.5">Not found in this repository's CLI configuration, so left out: {missing.join(', ')}.</p>}
      {error && <p role="alert" className="text-rose-700 mt-1.5">{error}</p>}
    </div>
  );
};
