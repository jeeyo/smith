import React, { useCallback, useEffect, useRef, useState } from 'react';
import { MessageSquarePlus, PanelBottom, PanelRight, Plus, Terminal as TerminalIcon, X } from 'lucide-react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import '@xterm/xterm/css/xterm.css';
import type { TerminalInfo } from '../../shared/types.ts';

export type PanelPosition = 'bottom' | 'right';

interface Layout {
  position: PanelPosition;
  /** Pixels: the height at the bottom, the width at the right. */
  size: Record<PanelPosition, number>;
}

const LAYOUT_KEY = 'smith_terminal_panel';
const DEFAULT_LAYOUT: Layout = { position: 'bottom', size: { bottom: 280, right: 460 } };
const SMALLEST = 120;
/** How much output goes to the team when none is selected. */
const LAST_LINES = 200;

function savedLayout(): Layout {
  try {
    const saved = JSON.parse(localStorage.getItem(LAYOUT_KEY) || '{}');
    const size = (p: PanelPosition) => (Number(saved.size?.[p]) >= SMALLEST ? Number(saved.size[p]) : DEFAULT_LAYOUT.size[p]);
    return { position: saved.position === 'right' ? 'right' : 'bottom', size: { bottom: size('bottom'), right: size('right') } };
  } catch {
    return DEFAULT_LAYOUT;
  }
}

/** The open terminals and where their panel is. `onEnded` runs when one that was opened with a command ends. */
export function useTerminals(onEnded: () => void) {
  const [terminals, setTerminals] = useState<TerminalInfo[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [error, setError] = useState('');
  const [layout, setLayout] = useState<Layout>(savedLayout);
  const withCommand = useRef(new Set<string>());
  const views = useRef(new Map<string, Terminal>());
  const [hasSelection, setHasSelection] = useState(false);

  // Shells outlive the page; pick up the ones left open.
  useEffect(() => {
    fetch('/api/v1/system/pty')
      .then(r => r.json())
      .then(({ terminals: open = [] }: { terminals?: TerminalInfo[] }) => {
        setTerminals(prev => [...open.filter(t => !prev.some(p => p.ptyId === t.ptyId)), ...prev]);
        setActiveId(prev => prev || open.at(-1)?.ptyId || null);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout));
    } catch {}
  }, [layout]);

  const create = async (cwd?: string, run?: string) => {
    setIsOpen(true);
    setError('');
    try {
      const res = await fetch('/api/v1/system/pty/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cwd, run })
      });
      const info = await res.json();
      if (!res.ok) return setError(info.error || 'The terminal could not be started.');
      if (run) withCommand.current.add(info.ptyId);
      setTerminals(prev => [...prev, info]);
      setActiveId(info.ptyId);
    } catch {
      setError('Could not reach the server.');
    }
  };

  const remove = (id: string) => {
    const index = terminals.findIndex(t => t.ptyId === id);
    const left = terminals.filter(t => t.ptyId !== id);
    setTerminals(left);
    if (activeId === id) setActiveId((left[index] || left.at(-1))?.ptyId || null);
    if (left.length === 0) setIsOpen(false);
    if (withCommand.current.delete(id)) onEnded();
  };

  const close = (id: string) => {
    fetch(`/api/v1/system/pty/${id}`, { method: 'DELETE' }).catch(() => {});
    remove(id);
  };

  /** The selected text of the terminal in front or, without a selection, the last of its output. */
  const output = (): string => {
    const term = activeId ? views.current.get(activeId) : undefined;
    if (!term) return '';
    if (term.hasSelection()) return term.getSelection().trim();
    const { buffer: { active: buffer } } = term;
    const lines: string[] = [];
    for (let i = Math.max(0, buffer.length - LAST_LINES); i < buffer.length; i++) {
      const line = buffer.getLine(i);
      const text = line?.translateToString(true) || '';
      if (line?.isWrapped && lines.length > 0) lines[lines.length - 1] += text;
      else lines.push(text);
    }
    return lines.join('\n').trim();
  };

  return {
    terminals,
    views: views.current,
    hasSelection,
    setHasSelection,
    output,
    activeId,
    isOpen,
    error,
    layout,
    create,
    close,
    remove,
    select: setActiveId,
    hide: () => setIsOpen(false),
    /** Shows or hides the panel; showing it without a terminal starts one. */
    toggle: (cwd?: string) => {
      if (isOpen) setIsOpen(false);
      else if (terminals.length > 0) setIsOpen(true);
      else void create(cwd);
    },
    move: () => setLayout(prev => ({ ...prev, position: prev.position === 'bottom' ? 'right' : 'bottom' })),
    resize: useCallback((size: number) => setLayout(prev => ({ ...prev, size: { ...prev.size, [prev.position]: Math.max(SMALLEST, Math.round(size)) } })), [])
  };
}

const baseName = (p: string) => p.split(/[\\/]/).filter(Boolean).at(-1) || p;

const THEME = {
  background: '#0C1A1C', foreground: '#DAE6E1', cursor: '#45D69B', cursorAccent: '#0C1A1C', selectionBackground: '#036946',
  black: '#223031', red: '#F66881', green: '#5BB74C', yellow: '#D7A623', blue: '#49A8E4', magenta: '#C78BFF', cyan: '#4FC1C9', white: '#C6D2CE',
  brightBlack: '#929F9D', brightRed: '#FEA6B0', brightGreen: '#97D68D', brightYellow: '#F0CE83', brightBlue: '#8ECBF6', brightMagenta: '#D6AEFF', brightCyan: '#8BDDE3', brightWhite: '#FAFAFA'
};

/** One shell. It stays mounted while another tab or none is shown, and so keeps its screen. */
const TerminalView: React.FC<{ info: TerminalInfo; isShown: boolean; views: Map<string, Terminal>; onSelection: (has: boolean) => void; onExit: () => void }> = ({ info, isShown, views, onSelection, onExit }) => {
  const host = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal | null>(null);
  const exit = useRef(onExit);
  exit.current = onExit;

  useEffect(() => {
    const term = new Terminal({
      theme: THEME,
      // The Nerd Fonts, where installed, have the icons many shell prompts use.
      fontFamily: '"JetBrains Mono", "JetBrainsMono Nerd Font Mono", "MesloLGS NF", "MesloLGS Nerd Font Mono", "Hack Nerd Font Mono", "FiraCode Nerd Font Mono", "Symbols Nerd Font Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
      fontSize: 12.5,
      lineHeight: 1.2,
      cursorBlink: true,
      scrollback: 10_000,
      macOptionIsMeta: true,
      convertEol: !info.tty
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.loadAddon(new WebLinksAddon((_event, url) => window.open(url, '_blank', 'noopener')));
    term.open(host.current!);
    terminal.current = term;
    views.set(info.ptyId, term);
    term.onSelectionChange(() => onSelection(term.hasSelection()));

    let ws: WebSocket | undefined;
    let ended = false;
    let retry: number | undefined;
    let isLost = false;
    const send = (message: object) => ws?.readyState === WebSocket.OPEN && ws.send(JSON.stringify(message));
    const connect = () => {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${protocol}//${window.location.host}/ws/pty/${info.ptyId}`);
      const started = Date.now();
      ws.onopen = () => {
        // The server sends the earlier output again.
        if (isLost) term.reset();
        isLost = false;
        send({ type: 'resize', cols: term.cols, rows: term.rows });
      };
      ws.onmessage = event => {
        const message = JSON.parse(event.data);
        if (message.type === 'pty:data') term.write(message.data);
        if (message.type !== 'pty:exit') return;
        ended = true;
        // One that fails at once has something to say; any other goes the way of its shell.
        if (message.code !== 0 && Date.now() - started < 3000) term.write('\r\n\x1b[90m[The shell ended. Close this tab to go on.]\x1b[0m\r\n');
        else exit.current();
      };
      ws.onclose = () => {
        if (ended) return;
        if (!isLost) term.write('\r\n\x1b[90m[Lost the connection to Smith. Trying again…]\x1b[0m\r\n');
        isLost = true;
        retry = window.setTimeout(connect, 1500);
      };
    };
    term.onData(data => {
      if (!info.tty) term.write(data === '\r' ? '\r\n' : data);
      send({ type: 'input', data });
    });
    term.onResize(({ cols, rows }) => send({ type: 'resize', cols, rows }));

    // Also runs when the tab or the panel is shown again. A hidden one has no size to fit to.
    const observer = new ResizeObserver(() => {
      if (!host.current?.offsetWidth || !host.current.offsetHeight) return;
      fit.fit();
      // Not before it has its size, or earlier output would be laid out for another one.
      if (!ws) connect();
    });
    observer.observe(host.current!);
    return () => {
      ended = true;
      clearTimeout(retry);
      views.delete(info.ptyId);
      observer.disconnect();
      ws?.close();
      term.dispose();
      terminal.current = null;
    };
  }, [info.ptyId]);

  useEffect(() => {
    if (!isShown) return;
    terminal.current?.focus();
    onSelection(!!terminal.current?.hasSelection());
  }, [isShown]);

  // The padding is outside the measured element; the fit would count it as room for text.
  return (
    <div className={`h-full w-full pl-3 pt-2 ${isShown ? '' : 'hidden'}`}>
      <div ref={host} className="h-full w-full overflow-hidden" />
    </div>
  );
};

interface TerminalPanelProps {
  state: ReturnType<typeof useTerminals>;
  onNew: () => void;
  /** Takes output to the chat; not given while there is no session. */
  onSend?: () => void;
}

const button = 'p-1.5 rounded text-ink-400 hover:text-ink-800 hover:bg-ink-100 transition-colors';

/** Sits in a flex container that is a column for the bottom position and a row for the right one. */
export const TerminalPanel: React.FC<TerminalPanelProps> = ({ state, onNew, onSend }) => {
  const { terminals, activeId, isOpen, error, layout } = state;
  const { position } = layout;
  const panel = useRef<HTMLElement>(null);
  const atRight = position === 'right';
  const tabs = useRef<HTMLDivElement>(null);
  useEffect(() => {
    tabs.current?.querySelector('[aria-selected="true"]')?.parentElement?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeId, isOpen]);

  const drag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const box = panel.current!.getBoundingClientRect();
    state.resize(atRight ? box.right - event.clientX : box.bottom - event.clientY);
  };

  return (
    // On phones it is at the bottom whatever was chosen; there is no room beside the chat.
    <section
      ref={panel}
      aria-label="Terminal"
      style={{ '--size': `${layout.size[position]}px` } as React.CSSProperties}
      className={`${isOpen ? 'flex' : 'hidden'} relative flex-col flex-shrink-0 min-w-0 bg-ink-25 border-ink-200 border-t ${
        atRight ? 'h-[45%] md:h-auto md:w-[var(--size)] md:max-w-[70%] md:border-t-0 md:border-l' : 'h-[var(--size)] max-h-[75%]'
      }`}
    >
      <div
        role="separator"
        aria-label="Resize the terminal"
        aria-orientation={atRight ? 'vertical' : 'horizontal'}
        tabIndex={0}
        onPointerDown={e => { e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); }}
        onPointerMove={drag}
        onKeyDown={e => {
          const by = { ArrowUp: 1, ArrowLeft: 1, ArrowDown: -1, ArrowRight: -1 }[e.key];
          if (by) { e.preventDefault(); state.resize(layout.size[position] + by * 24); }
        }}
        className={`absolute z-10 touch-none hover:bg-jade-300 active:bg-jade-400 transition-colors ${
          atRight ? 'hidden md:block -left-[3px] inset-y-0 w-[5px] cursor-col-resize' : '-top-[3px] inset-x-0 h-[5px] cursor-row-resize'
        }`}
      />
      <div className="flex items-center justify-between gap-2 pl-2 pr-1.5 h-9 flex-shrink-0 border-b border-ink-200">
        <div ref={tabs} role="tablist" aria-label="Terminals" className="flex items-stretch gap-1 min-w-0 h-full overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {terminals.map(t => {
            const on = t.ptyId === activeId;
            const name = `${baseName(t.command)} · ${baseName(t.cwd)}`;
            return (
              <div key={t.ptyId} title={t.cwd} className={`group flex items-center gap-1 pl-2 pr-1 border-b-2 text-[11.5px] whitespace-nowrap ${on ? 'border-jade-400 text-ink-900' : 'border-transparent text-ink-500 hover:text-ink-800'}`}>
                <button role="tab" aria-selected={on} onClick={() => state.select(t.ptyId)} className="flex items-center gap-1.5 max-w-[160px]">
                  <TerminalIcon className="w-3 h-3 flex-shrink-0" />
                  <span className="truncate">{name}</span>
                </button>
                <button onClick={() => state.close(t.ptyId)} aria-label={`Close terminal ${name}`} className="p-0.5 rounded text-ink-400 hover:text-ink-900 hover:bg-ink-100">
                  <X className="w-3 h-3" />
                </button>
              </div>
            );
          })}
        </div>
        <div className="flex items-center flex-shrink-0">
          {onSend && state.hasSelection && (
            <button onClick={onSend} className="flex items-center gap-1 mr-1 px-2 py-1 rounded bg-jade-400 hover:bg-jade-500 text-ink-25 text-[11px] whitespace-nowrap">
              <MessageSquarePlus className="w-3 h-3" /> Send to team
            </button>
          )}
          <button onClick={onNew} aria-label="New terminal" title="New terminal (Ctrl+Shift+`)" className={button}><Plus className="w-3.5 h-3.5" /></button>
          <button onClick={state.move} aria-label={atRight ? 'Move the terminal to the bottom' : 'Move the terminal to the right'} title={atRight ? 'Move to the bottom' : 'Move to the right'} className={`hidden md:block ${button}`}>
            {atRight ? <PanelBottom className="w-3.5 h-3.5" /> : <PanelRight className="w-3.5 h-3.5" />}
          </button>
          <button onClick={state.hide} aria-label="Hide the terminal" title="Hide (Ctrl+`). Shells keep running." className={button}><X className="w-3.5 h-3.5" /></button>
        </div>
      </div>
      {error && <p role="alert" className="px-3 py-2 text-xs text-rose-700 bg-rose-50">{error}</p>}
      <div className="flex-1 min-h-0">
        {terminals.map(t => (
          <TerminalView key={t.ptyId} info={t} isShown={isOpen && t.ptyId === activeId} views={state.views} onSelection={state.setHasSelection} onExit={() => state.remove(t.ptyId)} />
        ))}
      </div>
    </section>
  );
};
