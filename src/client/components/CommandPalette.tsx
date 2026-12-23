import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Search } from 'lucide-react';

export interface Command {
  id: string;
  label: string;
  /** Shown beside the label and searched as well. */
  detail?: string;
  /** Other words people may type for it. */
  words?: string;
  keys?: string;
  /** Listed only once something is typed. */
  onlyFound?: boolean;
  run: () => void;
}

/** Nobody scrolls further; a repository can have thousands of files. */
const MOST = 100;

/** Commands holding every typed word, best match first; the given order decides between equals. */
export function findCommands(commands: Command[], query: string): Command[] {
  const typed = query.toLowerCase().split(/\s+/).filter(Boolean);
  const score = (command: Command): number => {
    const label = command.label.toLowerCase();
    const all = `${label} ${command.detail || ''} ${command.words || ''}`.toLowerCase();
    let total = label.startsWith(typed.join(' ')) ? 3 : 0;
    for (const word of typed) {
      if (!all.includes(word)) return -1;
      total += label.split(/\s+/).some(w => w.startsWith(word)) ? 2 : label.includes(word) ? 1 : 0;
    }
    return total;
  };
  return commands
    .filter(c => typed.length > 0 || !c.onlyFound)
    .map((command, index) => ({ command, index, score: score(command) }))
    .filter(c => c.score >= 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, MOST)
    .map(c => c.command);
}

export const CommandPalette: React.FC<{ commands: Command[]; onClose: () => void }> = ({ commands, onClose }) => {
  const [query, setQuery] = useState('');
  const [at, setAt] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const before = useRef(document.activeElement as HTMLElement | null);
  const found = useMemo(() => findCommands(commands, query), [commands, query]);
  const current = Math.min(at, found.length - 1);

  useEffect(() => input.current?.focus(), []);
  useEffect(() => {
    list.current?.children[current]?.scrollIntoView({ block: 'nearest' });
  }, [current]);

  const cancel = () => {
    onClose();
    before.current?.focus();
  };
  const run = (command?: Command) => {
    if (!command) return;
    cancel();
    command.run();
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-start justify-center bg-black/60 px-3 pt-[12vh]" onMouseDown={e => e.target === e.currentTarget && cancel()}>
      <div role="dialog" aria-modal="true" aria-label="Command palette" className="w-full max-w-xl bg-ink-0 shadow-float rounded-xl overflow-hidden">
        <div className="flex items-center gap-2 px-3 border-b border-ink-200">
          <Search className="w-4 h-4 text-ink-400 flex-shrink-0" />
          <input
            ref={input}
            role="combobox"
            aria-expanded="true"
            aria-controls="commands"
            aria-activedescendant={found[current] ? `command-${found[current].id}` : undefined}
            aria-label="Type a command or a file name"
            value={query}
            onChange={e => { setQuery(e.target.value); setAt(0); }}
            onKeyDown={e => {
              const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
              if (step && found.length > 0) setAt((current + step + found.length) % found.length);
              // While composing, Enter picks a character.
              else if (e.key === 'Enter' && !e.nativeEvent.isComposing) run(found[current]);
              else if (e.key === 'Escape') cancel();
              // The list is moved through with the arrows; focus stays in the field.
              else if (e.key !== 'Tab') return;
              e.preventDefault();
            }}
            placeholder="Type a command or a file name"
            className="flex-1 min-w-0 bg-transparent py-3 text-sm text-ink-900 placeholder-ink-400 outline-none focus-visible:outline-none"
          />
        </div>
        <div id="commands" role="listbox" aria-label="Commands" ref={list} className="max-h-[50vh] overflow-y-auto p-1">
          {found.map((command, i) => (
            <div
              key={command.id}
              id={`command-${command.id}`}
              role="option"
              aria-selected={i === current}
              onMouseMove={() => setAt(i)}
              onClick={() => run(command)}
              className={`flex items-center gap-2 px-2.5 py-2 rounded text-[13px] cursor-pointer ${i === current ? 'bg-jade-200 text-ink-900' : 'text-ink-700'}`}
            >
              <span className="flex-shrink-0 max-w-[70%] truncate">{command.label}</span>
              {command.detail && <span className={`truncate text-xs ${i === current ? 'text-jade-700' : 'text-ink-400'}`}>{command.detail}</span>}
              {command.keys && <kbd className="ml-auto flex-shrink-0 font-mono text-[11px] text-ink-500">{command.keys}</kbd>}
            </div>
          ))}
        </div>
        {found.length === 0 && <p className="px-3 pb-3 text-xs text-ink-500">No command or file matches.</p>}
      </div>
    </div>
  );
};
