import React from 'react';
import { Terminal, RefreshCw, Sliders, GitBranch, FileDiff, Download } from 'lucide-react';
import { CostWidget } from './CostWidget.tsx';
import { Logo } from './Logo.tsx';
import { Session, SessionCostSummary, DiscoveredModel, AgentHealthStatus } from '../../shared/types.ts';

interface TopBarProps {
  currentSession?: Session;
  costSummary?: SessionCostSummary;
  onOpenNewSession: () => void;
  onOpenCustomizations: () => void;
  onRefreshModels: () => void;
  isRefreshingModels?: boolean;
  availableModels?: DiscoveredModel[];
  agentHealth?: Record<string, AgentHealthStatus>;
  /** With a command, opens a terminal running it; without, shows or hides the panel. */
  onOpenTerminal?: (cmd?: string) => void;
  isTerminalOpen?: boolean;
  onToggleSidebar?: () => void;
  isSidebarCollapsed?: boolean;
  onOpenSettings?: () => void;
  /** Opens the sidebar drawer on phones. */
  onOpenNav?: () => void;
  onToggleFiles?: () => void;
  isFilesOpen?: boolean;
  /** CLIs with a worker of this session that is away, with what they said. */
  failingClis?: Record<string, string>;
}

const HARNESSES: Array<{ id: string; label: string; login: string }> = [
  { id: 'claude', label: 'Claude', login: 'claude login' },
  { id: 'codex', label: 'Codex', login: 'codex login' },
  { id: 'opencode', label: 'OpenCode', login: 'opencode auth login' },
  { id: 'cursor', label: 'Cursor', login: 'cursor-agent login' }
];

const iconButton = 'p-2 rounded-lg text-ink-400 hover:text-ink-800 hover:bg-ink-100 transition-colors';

export const TopBar: React.FC<TopBarProps> = ({
  currentSession,
  costSummary,
  onOpenCustomizations,
  onRefreshModels,
  isRefreshingModels,
  agentHealth = {},
  onOpenTerminal,
  isTerminalOpen,
  onOpenNav,
  onToggleFiles,
  isFilesOpen,
  failingClis
}) => (
  <header className="h-14 px-3 md:px-5 pt-[env(safe-area-inset-top)] box-content flex items-center justify-between gap-2 md:gap-4 select-none flex-shrink-0 border-b border-ink-200 bg-ink-25">
    <div className="flex items-center gap-2.5 md:gap-3 min-w-0">
      {onOpenNav && (
        <button onClick={onOpenNav} aria-label="Open menu" className="md:hidden flex-shrink-0 rounded-lg active:opacity-70">
          <Logo size={30} />
        </button>
      )}
      {currentSession ? (
        <>
          <span className="font-semibold text-sm text-ink-900 truncate max-w-[160px] sm:max-w-[280px]" title={currentSession.name}>
            {currentSession.name}
          </span>
          <span className="hidden md:flex items-center gap-1 px-2 py-0.5 rounded bg-ink-50 text-ink-500 text-[11px] font-mono">
            <GitBranch className="w-3 h-3 flex-shrink-0" />
            <span className="truncate max-w-[200px]">{currentSession.worktree?.branch || 'main'}</span>
          </span>
        </>
      ) : (
        <span className="text-sm text-ink-400">No session selected</span>
      )}
    </div>

    <div className="flex items-center gap-0.5 md:gap-1.5 flex-shrink-0">
      <div className="hidden xl:flex items-center gap-1 mr-1">
        {HARNESSES.map(h => {
          const health = agentHealth[h.id];
          const failing = health?.status === 'ready' ? failingClis?.[h.id] : undefined;
          const status = failing ? 'failing' : health?.status;
          const tone =
            status === 'ready'
              ? 'bg-moss-50 text-moss-700'
              : status === 'failing'
              ? 'bg-rose-50 text-rose-700 hover:bg-rose-100 cursor-pointer'
              : status === 'not_installed'
              ? 'bg-ink-50 text-ink-400'
              : 'bg-butter-50 text-butter-700';
          const dot =
            status === 'ready' ? 'bg-moss-400' : status === 'failing' ? 'bg-rose-400' : status === 'not_installed' ? 'bg-ink-300' : 'bg-butter-400';
          const suffix = status === 'failing' ? ' · failing' : status === 'not_installed' ? ' · not installed' : '';
          return (
            <button
              key={h.id}
              onClick={() => status === 'failing' && onOpenTerminal && onOpenTerminal(h.login)}
              title={failing ? `${failing}\n\nClick to log in, if that is the reason.` : health?.message || h.label}
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded text-[11px] font-medium transition-colors ${tone} ${status === 'failing' ? '' : 'cursor-default'}`}
            >
              <span className={`w-1.5 h-1.5 rounded-full ${dot}`} />
              {h.label}
              {suffix && <span className="font-normal opacity-80">{suffix}</span>}
            </button>
          );
        })}
        <button onClick={onRefreshModels} title="Re-check agent CLIs and models" disabled={isRefreshingModels} className={iconButton}>
          <RefreshCw className={`w-3.5 h-3.5 ${isRefreshingModels ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {costSummary && <CostWidget costSummary={costSummary} />}

      {currentSession && (
        <a href={`/api/v1/sessions/${currentSession.id}/chat?download=1`} download aria-label="Export the conversation" title="Export the conversation as JSON" className={iconButton}>
          <Download className="w-4 h-4" />
        </a>
      )}
      {onToggleFiles && (
        <button onClick={onToggleFiles} aria-pressed={!!isFilesOpen} aria-label="Changes and files" title="Changes and files" className={isFilesOpen ? 'p-2 rounded-lg text-jade-700 bg-jade-100' : iconButton}>
          <FileDiff className="w-4 h-4" />
        </button>
      )}
      {onOpenTerminal && (
        <button onClick={() => onOpenTerminal('')} aria-pressed={!!isTerminalOpen} aria-label="Terminal" title="Terminal (Ctrl+`)" className={isTerminalOpen ? 'p-2 rounded-lg text-jade-700 bg-jade-100' : iconButton}>
          <Terminal className="w-4 h-4" />
        </button>
      )}
      <button onClick={onOpenCustomizations} title="Session skills and MCP servers" className={iconButton}>
        <Sliders className="w-4 h-4" />
      </button>
    </div>
  </header>
);
