import React, { useEffect, useState } from 'react';
import { X, Plus, Trash2, Users, ShieldCheck, Sliders } from 'lucide-react';
import { AgentHealthStatus, BranchList, CliOff, DiscoveredModel, SessionCreateInput, TeamPreset } from '../../shared/types.ts';
import { DEFAULT_TIER, HarnessId, ReviewMode, Tier } from '../../shared/board.ts';
import { missingPicks, offExcept, picksFrom } from '../../shared/team-presets.ts';
import { CliToolPicker, useCliTools } from './CliToolPicker.tsx';
import { TeamPicker } from './TeamPicker.tsx';
import { FolderPicker } from './FolderPicker.tsx';

export interface WorkerSlot {
  key: string;
  agentId: HarnessId;
  model: string;
  tier: Tier;
}

interface NewSessionModalProps {
  isOpen: boolean;
  onClose: () => void;
  availableModels: DiscoveredModel[];
  agentHealth?: Record<string, AgentHealthStatus>;
  onCreateSession: (input: SessionCreateInput) => Promise<string | null>;
}

export const HARNESS_LABELS: Record<HarnessId, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  opencode: 'OpenCode',
  cursor: 'Cursor CLI'
};

export const REVIEW_MODES: Array<{ id: ReviewMode; label: string; hint: string }> = [
  { id: 'fast', label: 'Fast', hint: 'No card reviews. For small goals.' },
  { id: 'normal', label: 'Normal', hint: 'Larger or riskier cards are reviewed by another worker.' },
  { id: 'thorough', label: 'Thorough', hint: 'Every card is reviewed by another worker.' }
];

let slotCounter = 0;
const newKey = () => `w-${++slotCounter}`;

export const NewSessionModal: React.FC<NewSessionModalProps> = ({ isOpen, onClose, availableModels, agentHealth, onCreateSession }) => {
  const [name, setName] = useState('');
  const [repoPath, setRepoPath] = useState('');
  const [baseBranch, setBaseBranch] = useState('');
  const [branchList, setBranchList] = useState<BranchList | null>(null);
  const branches = branchList?.branches || [];
  const [onExisting, setOnExisting] = useState(false);
  const [branch, setBranch] = useState('');
  const [compareWith, setCompareWith] = useState('');
  const [branchError, setBranchError] = useState('');
  const [branchesLoading, setBranchesLoading] = useState(false);
  const [folderPickerOpen, setFolderPickerOpen] = useState(false);
  const [reviewMode, setReviewMode] = useState<ReviewMode>('normal');
  const [workers, setWorkers] = useState<WorkerSlot[]>([]);
  const [error, setError] = useState('');
  const [isCreating, setIsCreating] = useState(false);

  const harnessState = (id: HarnessId): { usable: boolean; label?: string } => {
    const health = agentHealth?.[id];
    if (!health) return { usable: true };
    if (!health.installed || health.status === 'not_installed') return { usable: false, label: 'not installed' };
    if (health.status === 'error') return { usable: false, label: 'not working' };
    return { usable: true };
  };

  const modelsFor = (id: HarnessId) => availableModels.filter(m => m.agentId === id);
  const defaultModel = (id: HarnessId) => {
    const models = modelsFor(id);
    return (models.find(m => m.isDefault) || models[0])?.id || '';
  };

  // When the dialog opens: the default workspace, and one worker per usable harness.
  useEffect(() => {
    if (!isOpen) return;
    setError('');
    fetch('/api/v1/system/config')
      .then(r => r.json())
      .then(cfg => setRepoPath(prev => prev || cfg.app?.defaultRepoPath || ''))
      .catch(() => {});
    setWorkers(prev => {
      if (prev.length > 0) return prev;
      const usable = (Object.keys(HARNESS_LABELS) as HarnessId[]).filter(h => harnessState(h).usable && agentHealth?.[h]);
      const picks: HarnessId[] = usable.length >= 2 ? usable.slice(0, 2) : usable.length === 1 ? [usable[0], usable[0]] : ['claude'];
      return picks.map(h => {
        const model = defaultModel(h);
        return { key: newKey(), agentId: h, model, tier: DEFAULT_TIER };
      });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || !repoPath.trim()) { setBranchList(null); setBaseBranch(''); return; }
    const abort = new AbortController();
    setBranchesLoading(true); setBranchError(''); setBranchList(null);
    const timer = setTimeout(() => {
      fetch(`/api/v1/system/branches?${new URLSearchParams({ path: repoPath.trim() })}`, { signal: abort.signal })
        .then(async response => { const data = await response.json(); if (!response.ok) throw new Error(data.error); return data; })
        .then((data: BranchList) => {
          setBranchList(data);
          const keep = (fallback: string) => (previous: string) => data.branches.includes(previous) ? previous : fallback;
          setBaseBranch(keep(data.defaultBranch));
          setCompareWith(keep(data.mainBranch));
          setBranch(previous => data.existing.some(b => b.name === previous) ? previous : '');
        })
        .catch(err => { if (err.name !== 'AbortError') { setBranchError(err.message); setBaseBranch(''); } })
        .finally(() => { if (!abort.signal.aborted) setBranchesLoading(false); });
    }, 250);
    return () => { clearTimeout(timer); abort.abort(); };
  }, [isOpen, repoPath]);

  // The CLIs are asked once the path is known to be a repository. Everything starts unpicked,
  // except what the chosen team uses.
  const [team, setTeam] = useState<TeamPreset | null>(null);
  const [off, setOff] = useState<CliOff>({});
  const isRepo = isOpen && !branchesLoading && !branchError && branches.length > 0;
  const cliTools = useCliTools(isRepo ? repoPath.trim() : '', workers.map(w => w.agentId));
  useEffect(() => setOff({}), [isOpen, repoPath]);
  useEffect(() => setOff(prev => offExcept(team?.tools || {}, cliTools.clis, prev)), [cliTools.clis, team]);

  const selectTeam = (next: TeamPreset | null, fill: boolean) => {
    setTeam(next);
    if (!next || !fill) return;
    setWorkers(next.agents.map(a => ({ ...a, key: newKey() })));
    setReviewMode(next.reviewMode);
    setOff({});
  };

  if (!isOpen) return null;

  const openAt = branchList?.existing.find(b => b.name === branch)?.openAt;

  const updateWorker = (key: string, patch: Partial<WorkerSlot>) => {
    setWorkers(prev =>
      prev.map(w => {
        if (w.key !== key) return w;
        const next = { ...w, ...patch };
        if (patch.agentId && patch.agentId !== w.agentId) next.model = defaultModel(patch.agentId);
        return next;
      })
    );
  };

  const addWorker = () => {
    const harness = ((Object.keys(HARNESS_LABELS) as HarnessId[]).find(h => harnessState(h).usable) || 'claude') as HarnessId;
    const model = defaultModel(harness);
    setWorkers(prev => [...prev, { key: newKey(), agentId: harness, model, tier: DEFAULT_TIER }]);
  };

  const complete = workers.filter(w => w.model.trim());
  const draft = complete.length > 0 && isRepo && !cliTools.loading && cliTools.clis.length > 0
    ? {
        agents: complete.map(w => ({ agentId: w.agentId, model: w.model.trim(), tier: w.tier })),
        reviewMode,
        tools: picksFrom(off, cliTools.clis, complete.map(w => w.agentId), team?.tools)
      }
    : null;

  const handleCreate = async () => {
    if (isCreating) return;
    if (!name.trim()) return setError('Give the session a name.');
    if (!repoPath.trim()) return setError('Set the repository path.');
    if (branchesLoading || branchError || (!onExisting && !baseBranch)) return setError(branchError || 'Choose a repository and an existing base branch.');
    if (onExisting && !branch) return setError('Choose the branch to continue on.');
    if (onExisting && !compareWith) return setError('Choose what to compare the branch with.');
    const valid = workers.filter(w => w.model.trim());
    if (valid.length === 0) return setError('Add at least one worker with a model.');
    if (cliTools.loading) return setError('Still asking your agent CLIs for their MCP servers and skills. Try again in a moment.');
    setError('');
    setIsCreating(true);
    try {
      const complaint = await onCreateSession({
        name: name.trim(),
        repoPath: repoPath.trim(),
        ...(onExisting ? { branch, baseBranch: compareWith } : { baseBranch: baseBranch.trim() || 'main' }),
        reviewMode,
        off: Object.fromEntries(Object.entries(off).filter(([cli]) => valid.some(w => w.agentId === cli))),
        agents: valid.map(w => ({ agentId: w.agentId, model: w.model.trim(), tier: w.tier }))
      });
      if (complaint) {
        setError(complaint);
        return;
      }
      setName('');
      setOnExisting(false);
      setBranch('');
      setWorkers([]);
      setTeam(null);
      onClose();
    } catch {
      setError('Could not create the session. Please try again.');
    } finally {
      setIsCreating(false);
    }
  };

  const inputClass =
    'w-full bg-ink-50 rounded-xl px-3 py-2 text-xs text-ink-900 placeholder-ink-400 ring-1 ring-ink-200 focus:outline-none focus:ring-jade-300 focus:bg-ink-0 transition';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-[2px] p-3 sm:p-4">
      <div role="dialog" aria-modal="true" aria-labelledby="new-session-title" aria-busy={isCreating} className="bg-ink-0 rounded-2xl w-full max-w-xl max-h-[92dvh] flex flex-col text-ink-900 shadow-float">
        <div className="px-5 sm:px-6 pt-5 sm:pt-6 pb-2 flex items-start justify-between">
          <div>
            <h2 id="new-session-title" className="text-base font-semibold">New session</h2>
            <p className="text-[12px] text-ink-500 mt-0.5">An isolated git worktree and a team of workers. You state the goal in the chat afterwards.</p>
          </div>
          <button onClick={onClose} disabled={isCreating} aria-label="Close new session" className="p-1.5 rounded-lg text-ink-400 hover:text-ink-800 hover:bg-ink-50 disabled:opacity-50">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-5 sm:px-6 py-4 text-xs">
          <fieldset disabled={isCreating} className="min-w-0 space-y-5">
            <div>
              <label htmlFor="session-name" className="block text-[11px] font-medium text-ink-500 mb-1.5">Name</label>
              <input id="session-name" autoFocus value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Checkout rewrite" className={inputClass} />
            </div>

            <div>
              <label htmlFor="session-repo" className="block text-[11px] font-medium text-ink-500 mb-1.5">Repository path</label>
              <div className="flex gap-2">
                <input id="session-repo" value={repoPath} onChange={e => setRepoPath(e.target.value)} placeholder="/Users/you/code/project" className={`${inputClass} font-mono min-w-0`} />
                <button onClick={() => setFolderPickerOpen(true)} className="px-3 rounded-xl bg-jade-100 text-jade-700" aria-label="Browse repository folders">Browse</button>
              </div>
            </div>
            <div>
              <span id="session-work-on" className="block text-[11px] font-medium text-ink-500 mb-1.5">Work on</span>
              <div role="radiogroup" aria-labelledby="session-work-on" className="grid grid-cols-2 gap-1.5 mb-3">
                {([[false, 'A new branch', 'Yours stay as they are until you merge.'], [true, 'An existing branch', 'Review, fix or continue what is on it.']] as const).map(([value, label, hint]) => (
                  <button key={label} type="button" role="radio" aria-checked={onExisting === value} onClick={() => setOnExisting(value)} className={`p-3 rounded-xl text-left transition-all ${onExisting === value ? 'bg-jade-50 ring-2 ring-jade-300' : 'bg-ink-50 hover:bg-ink-100'}`}>
                    <div className="font-medium text-ink-800">{label}</div>
                    <div className="text-[11px] text-ink-500 mt-0.5 leading-snug">{hint}</div>
                  </button>
                ))}
              </div>
              {onExisting ? (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-2">
                    <div className="min-w-0">
                      <label htmlFor="session-branch" className="block text-[11px] font-medium text-ink-500 mb-1.5">Branch</label>
                      <select id="session-branch" value={branch} disabled={!branchList?.existing.length} onChange={e => setBranch(e.target.value)} className={`${inputClass} font-mono`}>
                        {!branch && <option value="">{branchesLoading ? 'Loading…' : !branchList ? 'Choose folder first' : branchList.existing.length ? 'Choose a branch' : 'No other branches'}</option>}
                        {branchList?.existing.map(b => <option key={b.name} value={b.name}>{b.name}{b.openAt ? ' (checked out)' : ''}</option>)}
                      </select>
                    </div>
                    <div className="min-w-0">
                      <label htmlFor="session-compare" className="block text-[11px] font-medium text-ink-500 mb-1.5">Compare with</label>
                      <select id="session-compare" value={compareWith} disabled={branches.length === 0} onChange={e => setCompareWith(e.target.value)} className={`${inputClass} font-mono`}>
                        {!compareWith && <option value="">{branchesLoading ? 'Loading…' : 'Choose a branch'}</option>}
                        {branches.filter(b => b !== branch).map(b => <option key={b} value={b}>{b}</option>)}
                      </select>
                    </div>
                  </div>
                  <p className="text-[11px] text-ink-500 mt-1.5">Finished cards are committed straight to this branch. You can check it out yourself again once the session is deleted.</p>
                  {openAt && <p role="status" className="mt-1.5 text-butter-700 break-words">This branch is checked out in {openAt}. Switch to another branch there before you create the session.</p>}
                </>
              ) : (
                <div>
                  <label htmlFor="session-base" className="block text-[11px] font-medium text-ink-500 mb-1.5">Base branch</label>
                  <select id="session-base" value={baseBranch} disabled={branchesLoading || branches.length === 0} onChange={e => setBaseBranch(e.target.value)} className={`${inputClass} font-mono`}>
                    {!baseBranch && <option value="">{branchesLoading ? 'Loading…' : 'Choose folder first'}</option>}
                    {branches.map(b => <option key={b} value={b}>{b}</option>)}
                  </select>
                </div>
              )}
            </div>
            {branchError && <p role="alert" className="text-rose-700">{branchError}</p>}

            <TeamPicker isOpen={isOpen} team={team} draft={draft} missing={team && !cliTools.loading ? missingPicks(team.tools, cliTools.clis) : []} onSelect={selectTeam} />

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <span className="font-medium text-ink-800 flex items-center gap-1.5">
                  <Users className="w-3.5 h-3.5 text-ink-400" /> Workers
                </span>
                <button onClick={addWorker} className="flex items-center gap-1 px-2.5 py-1 rounded-lg text-jade-700 hover:bg-jade-50 font-medium">
                  <Plus className="w-3 h-3" /> Add worker
                </button>
              </div>
              <p className="text-[11px] text-ink-500 mb-2">
                All workers are peers; none leads. Workers on the same CLI and model share one subscription limit, and leave the team together when it is reached.
              </p>
              <div className="space-y-1.5">
                {workers.map((w, i) => {
                  const models = modelsFor(w.agentId);
                  const state = harnessState(w.agentId);
                  return (
                    <div key={w.key} className="flex flex-wrap sm:flex-nowrap items-center gap-1.5 p-1.5 rounded-xl bg-ink-50">
                      <span className="w-6 text-center text-ink-400 font-mono">{i + 1}</span>
                      <select
                        value={w.agentId}
                        onChange={e => updateWorker(w.key, { agentId: e.target.value as HarnessId })}
                        className="bg-ink-0 rounded-lg px-2 py-1.5 text-ink-800 focus:outline-none"
                      >
                        {(Object.keys(HARNESS_LABELS) as HarnessId[]).map(h => {
                          const s = harnessState(h);
                          return (
                            <option key={h} value={h} disabled={!s.usable}>
                              {HARNESS_LABELS[h]}{s.label ? ` (${s.label})` : ''}
                            </option>
                          );
                        })}
                      </select>
                      {models.length > 0 ? (
                        <select
                          value={w.model}
                          onChange={e => updateWorker(w.key, { model: e.target.value })}
                          className="flex-1 min-w-[150px] bg-ink-0 rounded-lg px-2 py-1.5 text-ink-800 font-mono focus:outline-none"
                        >
                          {!models.some(m => m.id === w.model) && <option value={w.model}>{w.model || 'choose a model'}</option>}
                          {models.map(m => (
                            <option key={m.id} value={m.id}>{m.name}</option>
                          ))}
                        </select>
                      ) : (
                        <input
                          value={w.model}
                          onChange={e => updateWorker(w.key, { model: e.target.value })}
                          placeholder="model id"
                          className="flex-1 min-w-[150px] bg-ink-0 rounded-lg px-2 py-1.5 text-ink-800 font-mono focus:outline-none"
                        />
                      )}
                      <select
                        value={w.tier}
                        title="How capable this model is. A card can require a minimum tier."
                        onChange={e => updateWorker(w.key, { tier: Number(e.target.value) as Tier })}
                        className="bg-ink-0 rounded-lg px-2 py-1.5 text-ink-800 focus:outline-none"
                      >
                        <option value={1}>Tier 1</option>
                        <option value={2}>Tier 2</option>
                        <option value={3}>Tier 3</option>
                      </select>
                      <button
                        onClick={() => setWorkers(prev => prev.filter(x => x.key !== w.key))}
                        title="Remove worker"
                        className="p-1.5 rounded-lg text-ink-400 hover:text-rose-600 hover:bg-rose-50"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                      {!state.usable && <span className="text-rose-600 text-[10px]">{state.label}</span>}
                    </div>
                  );
                })}
                {workers.length === 0 && <div className="text-ink-500 py-2">No workers yet.</div>}
              </div>
            </div>

            <div>
              <span className="font-medium text-ink-800 flex items-center gap-1.5 mb-1.5">
                <Sliders className="w-3.5 h-3.5 text-ink-400" /> MCP servers and skills
              </span>
              <p className="text-[11px] text-ink-500 mb-2">What your agent CLIs have configured. Pick what this session needs; its workers go without the rest. You can change this later.</p>
              {isRepo && workers.length > 0
                ? <CliToolPicker {...cliTools} off={off} onChange={setOff} />
                : <p className="text-ink-500">Choose a repository and a worker first.</p>}
            </div>

            <div>
              <span className="font-medium text-ink-800 flex items-center gap-1.5 mb-2">
                <ShieldCheck className="w-3.5 h-3.5 text-ink-400" /> Review mode
              </span>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5">
                {REVIEW_MODES.map(mode => (
                  <button
                    key={mode.id}
                    onClick={() => setReviewMode(mode.id)}
                    className={`p-3 rounded-xl text-left transition-all ${
                      reviewMode === mode.id ? 'bg-jade-50 ring-2 ring-jade-300' : 'bg-ink-50 hover:bg-ink-100'
                    }`}
                  >
                    <div className="font-medium text-ink-800">{mode.label}</div>
                    <div className="text-[11px] text-ink-500 mt-0.5 leading-snug">{mode.hint}</div>
                  </button>
                ))}
              </div>
              <p className="text-[11px] text-ink-500 mt-1.5">The finished goal is verified in every mode. You can change the mode while the team works.</p>
            </div>
          </fieldset>
        </div>

        {error && <div role="alert" className="shrink-0 max-h-28 overflow-y-auto px-5 sm:px-6 pt-2 text-xs text-rose-600 break-words">{error}</div>}

        <div className="shrink-0 px-5 sm:px-6 py-4 pb-[max(1rem,env(safe-area-inset-bottom))] flex items-center justify-end gap-2">
          <button onClick={onClose} disabled={isCreating} className="px-3.5 py-2 rounded-xl hover:bg-ink-50 text-ink-500 hover:text-ink-800 font-medium text-xs disabled:opacity-50">
            Cancel
          </button>
          <button onClick={handleCreate} disabled={isCreating || branchesLoading} className="px-4 py-2 rounded-xl bg-jade-400 hover:bg-jade-500 text-ink-25 font-medium text-xs disabled:opacity-50">
            {isCreating ? 'Creating…' : 'Create session'}
          </button>
        </div>
      </div>
      {folderPickerOpen && <FolderPicker initialPath={repoPath || undefined} onClose={() => setFolderPickerOpen(false)} onSelect={folder => { setRepoPath(folder); setFolderPickerOpen(false); }} />}
    </div>
  );
};
