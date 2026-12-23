import React, { useEffect, useMemo, useState } from 'react';
import { Check, Layers, RefreshCw, Search, Wrench } from 'lucide-react';
import type { CliOff, CliTool, CliTools } from '../../shared/types.ts';
import type { HarnessId } from '../../shared/board.ts';

type Kind = 'mcpServers' | 'skills';

/** One row of the list: CLIs that know a tool by the same name share it. */
export interface ToolRow extends CliTool {
  clis: Array<{ id: HarnessId; name: string }>;
}

export function toolRows(clis: CliTools[], kind: Kind): ToolRow[] {
  const rows = new Map<string, ToolRow>();
  for (const cli of clis) {
    if (!cli.selectable) continue;
    for (const tool of cli[kind]) {
      const row = rows.get(tool.id);
      if (row) {
        row.clis.push({ id: cli.agentId, name: cli.name });
        row.description ||= tool.description;
      } else {
        rows.set(tool.id, { ...tool, clis: [{ id: cli.agentId, name: cli.name }] });
      }
    }
  }
  return Array.from(rows.values()).sort((a, b) => a.name.localeCompare(b.name));
}

export const isPicked = (off: CliOff, kind: Kind, row: ToolRow) => row.clis.some(cli => !off[cli.id]?.[kind].includes(row.id));

export function pick(off: CliOff, kind: Kind, rows: ToolRow[], on: boolean): CliOff {
  const next = { ...off };
  for (const row of rows) {
    for (const { id } of row.clis) {
      const current = next[id] || { mcpServers: [], skills: [] };
      const rest = current[kind].filter(name => name !== row.id);
      next[id] = { ...current, [kind]: on ? rest : [...rest, row.id] };
    }
  }
  return next;
}

/** Asks for what the CLIs have configured in a repository. */
export function useCliTools(repoPath: string, agents: HarnessId[]) {
  const [clis, setClis] = useState<CliTools[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [refreshes, setRefreshes] = useState(0);
  const wanted = Array.from(new Set(agents)).sort().join(',');

  useEffect(() => {
    setError('');
    if (!repoPath || !wanted) { setClis([]); setLoading(false); return; }
    const abort = new AbortController();
    setLoading(true);
    fetch(`/api/v1/system/cli-tools?${new URLSearchParams({ path: repoPath, agents: wanted, ...(refreshes > 0 ? { refresh: 'true' } : {}) })}`, { signal: abort.signal })
      .then(async res => { const data = await res.json(); if (!res.ok) throw new Error(data.error); return data; })
      .then(data => { setClis(data.clis || []); setLoading(false); })
      .catch(err => { if (err.name !== 'AbortError') { setClis([]); setError(err.message); setLoading(false); } });
    return () => abort.abort();
  }, [repoPath, wanted, refreshes]);

  return { clis, loading, error, refresh: () => setRefreshes(n => n + 1) };
}

const ToolList: React.FC<{
  kind: Kind; icon: React.ReactNode; title: string; rows: ToolRow[]; off: CliOff; showClis: boolean; onChange: (off: CliOff) => void;
}> = ({ kind, icon, title, rows, off, showClis, onChange }) => {
  const [search, setSearch] = useState('');
  const words = search.trim().toLowerCase();
  const shown = words ? rows.filter(r => `${r.name} ${r.description || ''} ${r.source || ''}`.toLowerCase().includes(words)) : rows;
  const picked = rows.filter(r => isPicked(off, kind, r)).length;
  if (rows.length === 0) return null;
  return (
    <div role="group" aria-label={title}>
      <div className="flex items-center gap-2 mb-1.5">
        <span className="font-medium text-ink-800 flex items-center gap-1.5">{icon} {title}</span>
        <span className="text-[11px] text-ink-400">{picked} of {rows.length} picked</span>
        <span className="flex-1" />
        <button type="button" onClick={() => onChange(pick(off, kind, shown, true))} className="text-[11px] text-jade-700 hover:underline">{words ? 'Pick found' : 'Pick all'}</button>
        <button type="button" onClick={() => onChange(pick(off, kind, shown, false))} className="text-[11px] text-ink-500 hover:underline">{words ? 'Clear found' : 'Clear'}</button>
      </div>
      {rows.length > 8 && (
        <label className="flex items-center gap-2 px-3 py-1.5 mb-1.5 rounded-xl bg-ink-50 ring-1 ring-ink-200 focus-within:ring-jade-300">
          <Search className="w-3.5 h-3.5 text-ink-400" />
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder={`Search ${title.toLowerCase()}`} aria-label={`Search ${title.toLowerCase()}`} className="flex-1 min-w-0 bg-transparent text-xs text-ink-900 placeholder-ink-400 focus:outline-none" />
        </label>
      )}
      <div className="max-h-52 overflow-y-auto rounded-xl bg-ink-50 p-1">
        {shown.map(row => {
          const on = isPicked(off, kind, row);
          return (
            <button
              type="button"
              key={row.id}
              role="checkbox"
              aria-checked={on}
              title={row.description}
              onClick={() => onChange(pick(off, kind, [row], !on))}
              className={`w-full flex items-start gap-2 px-2 py-1.5 rounded-lg text-left transition-colors ${on ? 'bg-ink-0' : 'hover:bg-ink-100'}`}
            >
              <span className={`mt-[1px] w-3.5 h-3.5 rounded flex-shrink-0 flex items-center justify-center ${on ? 'bg-jade-400 text-ink-0' : 'bg-ink-0 ring-1 ring-ink-200'}`}>
                {on && <Check className="w-3 h-3" strokeWidth={3} />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-ink-800 break-words">{row.name}</span>
                {row.description && <span className="block truncate text-[11px] text-ink-500">{row.description}</span>}
              </span>
              <span className="flex-shrink-0 max-w-[45%] text-right text-[10.5px] text-ink-400">
                {[row.source, showClis && row.clis.map(c => c.name).join(', ')].filter(Boolean).join(' · ')}
              </span>
            </button>
          );
        })}
        {shown.length === 0 && <div className="px-2 py-1.5 text-ink-500">Nothing matches.</div>}
      </div>
    </div>
  );
};

/** Lets the user pick, from the servers and skills their CLIs have, the ones a session uses. */
export const CliToolPicker: React.FC<ReturnType<typeof useCliTools> & { off: CliOff; onChange: (off: CliOff) => void }> = ({ clis, loading, error, refresh, off, onChange }) => {
  const servers = useMemo(() => toolRows(clis, 'mcpServers'), [clis]);
  const skills = useMemo(() => toolRows(clis, 'skills'), [clis]);
  const usable = clis.filter(c => c.selectable);
  const showClis = usable.length > 1;

  if (loading) return <p role="status" className="text-ink-500">Asking your agent CLIs what they have configured…</p>;
  return (
    <div className="space-y-4">
      {error && <p role="alert" className="text-rose-700">{error}</p>}
      <ToolList kind="mcpServers" icon={<Wrench className="w-3.5 h-3.5 text-ink-400" />} title="MCP servers" rows={servers} off={off} showClis={showClis} onChange={onChange} />
      <ToolList kind="skills" icon={<Layers className="w-3.5 h-3.5 text-ink-400" />} title="Skills" rows={skills} off={off} showClis={showClis} onChange={onChange} />
      {usable.length > 0 && servers.length + skills.length === 0 && <p className="text-ink-500">{usable.map(c => c.name).join(' and ')} {usable.length > 1 ? 'have' : 'has'} no MCP servers or skills configured.</p>}
      {clis.filter(c => !c.selectable).map(c => (
        <p key={c.agentId} className="text-[11px] text-ink-500">
          {c.error
            ? `Could not list what ${c.name} has: ${c.error}. Its workers use everything it is configured with.`
            : `${c.name} cannot be limited to part of its configuration. Its workers use all of it: ${[...c.mcpServers, ...c.skills].map(t => t.name).join(', ') || 'nothing is configured'}.`}
        </p>
      ))}
      <button type="button" onClick={refresh} className="flex items-center gap-1.5 text-[11px] text-ink-500 hover:text-ink-800"><RefreshCw className="w-3 h-3" /> Look again</button>
    </div>
  );
};
