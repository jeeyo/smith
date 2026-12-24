import React, { useState, useEffect, useRef } from 'react';
import { TopBar } from './components/TopBar.tsx';
import { Sidebar } from './components/Sidebar.tsx';
import { SettingsView } from './components/SettingsView.tsx';
import { GoalChat } from './components/GoalChat.tsx';
import { CustomizationsDrawer } from './components/CustomizationsDrawer.tsx';
import { NewSessionModal } from './components/NewSessionModal.tsx';
import { FilesView } from './components/FilesPanel.tsx';
import { TerminalPanel, useTerminals } from './components/TerminalPanel.tsx';
import { Command, CommandPalette } from './components/CommandPalette.tsx';
import { StartupProgressModal } from './components/StartupProgressModal.tsx';
import { useServerEvents } from './live.ts';
import { newsIn, notificationSetting, notify, offerNotifications, setNotifications } from './notifications.ts';
import {
  Session,
  DiscoveredModel,
  SessionCostSummary,
  GoalChatMessage,
  AgentHealthStatus,
  Skill,
  CustomMCPServer,
  SessionCreateInput,
  ChatFile,
  ChatMode,
  ReviewComment
} from '../shared/types.ts';
import { BoardData, BoardLogEntry, GoalTerms, ReviewMode, Tier, TurnRecord } from '../shared/board.ts';

export const App: React.FC = () => {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [currentSession, setCurrentSession] = useState<Session | null>(null);
  const [availableModels, setAvailableModels] = useState<DiscoveredModel[]>([]);
  const [costSummary, setCostSummary] = useState<SessionCostSummary | undefined>();
  const [agentHealth, setAgentHealth] = useState<Record<string, AgentHealthStatus>>({});
  const [agentBinaries, setAgentBinaries] = useState<Record<string, string>>({});
  const [chatMessages, setChatMessages] = useState<GoalChatMessage[]>([]);
  const [isSending, setIsSending] = useState<boolean>(false);
  const [board, setBoard] = useState<BoardData | null>(null);
  const [boardLog, setBoardLog] = useState<BoardLogEntry[]>([]);
  const [runningTurns, setRunningTurns] = useState<TurnRecord[]>([]);
  const [recentTurns, setRecentTurns] = useState<TurnRecord[]>([]);

  // Layout & Navigation State
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState<boolean>(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState<boolean>(false);
  const [isMobileNavOpen, setIsMobileNavOpen] = useState<boolean>(false);

  // Modals & Drawers
  const [allSkills, setAllSkills] = useState<Skill[]>([]);
  const [allMCPs, setAllMCPs] = useState<CustomMCPServer[]>([]);
  const [isCustomizationsOpen, setIsCustomizationsOpen] = useState(false);
  const [isNewSessionOpen, setIsNewSessionOpen] = useState(false);
  const [isRefreshingModels, setIsRefreshingModels] = useState(false);
  const [isPaletteOpen, setIsPaletteOpen] = useState(false);
  const [isStartupModalOpen, setIsStartupModalOpen] = useState(true);
  const [sessionsLoaded, setSessionsLoaded] = useState(false);

  /** The panel beside the chat; the board has that place while it is closed. */
  const [filesView, setFilesView] = useState<FilesView | null>(null);
  // Another session has other turns and files; keep only the kind of view.
  useEffect(() => setFilesView(prev => prev && { tab: prev.tab }), [currentSession?.id]);

  // Initial Data Fetch
  useEffect(() => {
    fetchHealth();
    fetchModels();
    fetchCustomizations();
    fetchSessions();
  }, []);

  /** The session in front, also for what was started before a switch to another one. */
  const currentId = useRef<string | null>(null);
  /** Sessions with news the user has not looked at. */
  const [unseen, setUnseen] = useState<Set<string>>(new Set());
  const seen = (id?: string | null) => id && setUnseen(prev => (prev.has(id) ? new Set([...prev].filter(s => s !== id)) : prev));

  const tellNews = (sessionId: string, message: GoalChatMessage) => {
    const news = newsIn(message);
    if (!news || (document.hasFocus() && currentId.current === sessionId && !isSettingsOpen)) return;
    setUnseen(prev => new Set(prev).add(sessionId));
    if (document.hasFocus()) return;
    const session = sessions.find(s => s.id === sessionId);
    notify(`${session?.name || 'A session'} ${news.title}`, news.body, message.id, () => {
      setIsSettingsOpen(false);
      if (session) void selectSession(session);
    });
  };

  const handleEvent = (type: string, payload: any) => {
    // Another program changed something. What the user is looking at stays in front of them.
    if (type === 'smith:changed') return void refreshManagedState(currentId.current ? undefined : payload.sessionId).catch(console.error);
    if (type === 'session:state' && !sessions.some(s => s.id === payload.sessionId)) {
      // Made in another window or through the API.
      return void fetch('/api/v1/sessions').then(r => r.json()).then(data => data.sessions && setSessions(data.sessions)).catch(console.error);
    }
    if (type === 'session:state') return setSessions(prev => prev.map(s => (s.id === payload.sessionId ? { ...s, state: payload.state } : s)));
    if (type === 'chat:message') tellNews(payload.sessionId, payload.message);
    if (!currentId.current || payload.sessionId !== currentId.current) return;

    if (type === 'cost:updated') {
      setCostSummary(payload.sessionSummary);
    } else if (type === 'board:updated') {
      setBoard(payload.board);
      setRunningTurns(payload.runningTurns || []);
      if (payload.entry) setBoardLog(prev => [...prev.slice(-299), payload.entry]);
    } else if (type === 'chat:message') {
      setChatMessages(prev => {
        const withoutTemp = prev.filter(m => !(m.id.startsWith('temp-') && m.sender === payload.message.sender && m.content === payload.message.content));
        return withoutTemp.some(m => m.id === payload.message.id) ? withoutTemp : [...withoutTemp, payload.message];
      });
    } else if (type === 'turn:started') {
      setRunningTurns(prev => [...prev.filter(t => t.id !== payload.turn.id), payload.turn]);
    } else if (type === 'turn:activity') {
      setRunningTurns(prev => prev.map(t => (t.id === payload.turn.id ? payload.turn : t)));
    } else if (type === 'turn:ended') {
      setRunningTurns(prev => prev.filter(t => t.id !== payload.turn.id));
      setRecentTurns(prev => [...prev.slice(-29), payload.turn]);
      fetchCost(payload.sessionId);
    }
  };
  const isOffline = useServerEvents(handleEvent, () => {
    void fetchHealth();
    void refreshManagedState().catch(console.error);
  });

  useEffect(() => {
    if (!isSettingsOpen) seen(currentSession?.id);
    const onFocus = () => !isSettingsOpen && seen(currentId.current);
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [currentSession?.id, isSettingsOpen]);

  const waitingCount = sessions.filter(s => s.state === 'needs_answer' || unseen.has(s.id)).length;
  useEffect(() => {
    document.title = waitingCount > 0 ? `(${waitingCount}) Smith` : 'Smith';
  }, [waitingCount]);

  const fetchHealth = async () => {
    try {
      const res = await fetch('/api/v1/health');
      const data = await res.json();
      if (data.agents) setAgentHealth(data.agents);
      if (data.agentBinaries) setAgentBinaries(data.agentBinaries);
    } catch {
      // The server is not up yet; the startup dialog keeps polling.
    }
  };

  const fetchModels = async () => {
    try {
      const res = await fetch('/api/v1/system/models');
      const data = await res.json();
      setAvailableModels(data.models || []);
    } catch (err) {
      console.error(err);
    }
  };

  const fetchCustomizations = async () => {
    try {
      const res = await fetch('/api/v1/customizations');
      const data = await res.json();
      setAllSkills(data.skills || []);
      setAllMCPs(data.mcpServers || []);
    } catch (err) {
      console.error(err);
    }
  };

  const fetchSessions = async () => {
    try {
      const res = await fetch('/api/v1/sessions');
      const data = await res.json();
      const sessionList: Session[] = data.sessions || [];
      setSessions(sessionList);
      if (sessionList.length > 0 && !currentSession) {
        const lastActiveId = localStorage.getItem('smith_active_session_id');
        const matched = sessionList.find(s => s.id === lastActiveId);
        selectSession(matched || sessionList[0]);
      }
    } catch (err) {
      console.error(err);
    } finally {
      setSessionsLoaded(true);
    }
  };

  const selectSession = async (session: Session) => {
    currentId.current = session.id;
    setCurrentSession(session);
    try {
      localStorage.setItem('smith_active_session_id', session.id);
    } catch {}
    fetchChat(session.id);
    fetchCost(session.id);
    fetchBoard(session.id);
  };

  const fetchBoard = async (sessionId: string) => {
    try {
      const res = await fetch(`/api/v1/sessions/${sessionId}/board`);
      if (!res.ok) return;
      const data = await res.json();
      if (currentId.current !== sessionId) return;
      setBoard(data.board);
      setBoardLog(data.log || []);
      setRunningTurns(data.runningTurns || []);
      setRecentTurns(data.recentTurns || []);
    } catch (err) {
      console.error(err);
    }
  };

  const fetchChat = async (sessionId: string) => {
    try {
      const res = await fetch(`/api/v1/sessions/${sessionId}/chat`);
      const data = await res.json();
      if (currentId.current === sessionId) setChatMessages(data.messages || []);
    } catch (err) {
      console.error(err);
    }
  };

  const fetchCost = async (sessionId: string) => {
    try {
      const res = await fetch(`/api/v1/sessions/${sessionId}/cost`);
      const data = await res.json();
      if (currentId.current === sessionId) setCostSummary(data);
    } catch (err) {
      console.error(err);
    }
  };

  const handleDeleteSession = async (sessionId: string) => {
    try {
      const res = await fetch(`/api/v1/sessions/${sessionId}`, { method: 'DELETE' });
      if (res.ok) {
        setSessions(prev => {
          const updated = prev.filter(s => s.id !== sessionId);
          if (currentSession?.id === sessionId) {
            if (updated.length > 0) {
              selectSession(updated[0]);
            } else {
              currentId.current = null;
              setCurrentSession(null);
              setChatMessages([]);
              setBoard(null);
              setCostSummary(undefined);
            }
          }
          return updated;
        });
      }
    } catch (err) {
      console.error('Failed to delete session', err);
    }
  };

  const handleDeleteMultipleSessions = async (sessionIds: string[]) => {
    if (!sessionIds || sessionIds.length === 0) return;
    try {
      const res = await fetch('/api/v1/sessions/batch-delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionIds })
      });

      if (res.ok) {
        setSessions(prev => {
          const updated = prev.filter(s => !sessionIds.includes(s.id));
          if (currentSession && sessionIds.includes(currentSession.id)) {
            if (updated.length > 0) {
              selectSession(updated[0]);
            } else {
              currentId.current = null;
              setCurrentSession(null);
              setChatMessages([]);
              setBoard(null);
              setCostSummary(undefined);
            }
          }
          return updated;
        });
      } else {
        await Promise.all(sessionIds.map(id => fetch(`/api/v1/sessions/${id}`, { method: 'DELETE' })));
        setSessions(prev => {
          const updated = prev.filter(s => !sessionIds.includes(s.id));
          if (currentSession && sessionIds.includes(currentSession.id)) {
            if (updated.length > 0) {
              selectSession(updated[0]);
            } else {
              currentId.current = null;
              setCurrentSession(null);
              setChatMessages([]);
              setBoard(null);
              setCostSummary(undefined);
            }
          }
          return updated;
        });
      }
    } catch (err) {
      console.error('Failed to delete multiple sessions', err);
    }
  };

  const refreshManagedState = async (sessionId?: string) => {
    await fetchCustomizations();
    const response = await fetch('/api/v1/sessions');
    if (!response.ok) return;
    const data = await response.json();
    setSessions(data.sessions || []);
    const selected = (data.sessions || []).find((s: Session) => s.id === (sessionId || currentSession?.id));
    if (selected) await selectSession(selected);
    else if (currentSession && !(data.sessions || []).some((s: Session) => s.id === currentSession.id)) {
      currentId.current = null;
      setCurrentSession(null);
    }
  };

  const handleSendGoal = async (goal: string, mode: ChatMode = 'build', file?: ChatFile, until?: GoalTerms): Promise<string | null> => {
    if (!currentSession) return null;
    const sessionId = currentSession.id;
    setIsSending(true);
    offerNotifications();
    // Shown at once; replaced by the stored message when the server echoes it.
    setChatMessages(prev => [...prev, { id: `temp-${Date.now()}`, sender: 'user', content: goal || file!.name, timestamp: Date.now() }]);
    try {
      const res = await fetch(`/api/v1/sessions/${sessionId}/goal`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ goal, mode, file, until })
      });
      fetchChat(sessionId);
      fetchBoard(sessionId);
      return res.ok ? null : (await res.json()).error || 'That did not work.';
    } catch (err) {
      console.error('Failed to send', err);
      return 'Could not reach the server.';
    } finally {
      setIsSending(false);
    }
  };

  /** Remarks on diffs that were not sent yet, by session. */
  const [comments, setComments] = useState<Record<string, ReviewComment[]>>({});
  const handleSendComments = async (): Promise<string | null> => {
    if (!currentSession) return null;
    const sessionId = currentSession.id;
    try {
      const res = await fetch(`/api/v1/sessions/${sessionId}/review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ comments: comments[sessionId] })
      });
      if (!res.ok) return (await res.json()).error || 'That did not work.';
      setComments(prev => ({ ...prev, [sessionId]: [] }));
      offerNotifications();
      fetchChat(sessionId);
      fetchBoard(sessionId);
      return null;
    } catch {
      return 'Could not reach the server.';
    }
  };

  const handleStopGoal = async (): Promise<string | null> => {
    if (!currentSession) return null;
    try {
      const res = await fetch(`/api/v1/sessions/${currentSession.id}/goal/stop`, { method: 'POST' });
      return res.ok ? null : (await res.json()).error || 'That did not work.';
    } catch {
      return 'Could not reach the server.';
    }
  };

  const handlePlan = async (action: 'start' | 'stop'): Promise<string | null> => {
    if (!currentSession) return null;
    const sessionId = currentSession.id;
    try {
      const res = await fetch(`/api/v1/sessions/${sessionId}/plan/${action}`, { method: 'POST' });
      if (!res.ok) return (await res.json()).error || 'That did not work.';
      fetchChat(sessionId);
      fetchBoard(sessionId);
      // The board is where the work now shows.
      setFilesView(prev => (prev?.tab === 'plan' ? null : prev));
      return null;
    } catch {
      return 'Could not reach the server.';
    }
  };

  const boardAction = async (path: string, method: string, body?: unknown) => {
    if (!currentSession) return;
    const sessionId = currentSession.id;
    try {
      await fetch(`/api/v1/sessions/${sessionId}/board${path}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
      fetchBoard(sessionId);
    } catch (err) {
      console.error('Board action failed', err);
    }
  };

  const handleAnswerCard = async (cardId: string, answer: string) => {
    await boardAction(`/cards/${cardId}/answer`, 'POST', { answer });
    if (currentSession) fetchChat(currentSession.id);
  };
  const handleSetReviewMode = (mode: ReviewMode) => boardAction('/settings', 'PUT', { reviewMode: mode });
  const handleSetMinTier = (cardId: string, tier: Tier | null) => boardAction(`/cards/${cardId}`, 'PUT', { minTier: tier });

  const handleCreateSession = async (input: SessionCreateInput): Promise<string | null> => {
    try {
      const res = await fetch('/api/v1/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input)
      });
      const newSession = await res.json();
      if (!res.ok) {
        return newSession.error || 'Could not create the session.';
      }
      setSessions(prev => [newSession, ...prev.filter(s => s.id !== newSession.id)]);
      setIsSettingsOpen(false);
      selectSession(newSession);
      return null;
    } catch {
      return 'Could not reach the server. Please try again.';
    }
  };

  /** Re-probes the agent CLIs, for example after logging in; waiting goals then pick up. */
  const recheckAgents = async () => {
    try {
      const res = await fetch('/api/v1/system/agents/status?refresh=true');
      const data = await res.json();
      if (data.agents) setAgentHealth(data.agents);
    } catch (err) {
      console.error(err);
    }
  };

  const handleRefreshModels = async () => {
    setIsRefreshingModels(true);
    try {
      const res = await fetch('/api/v1/system/models/refresh', { method: 'POST' });
      const data = await res.json();
      setAvailableModels(data.models || []);
      await recheckAgents();
    } finally {
      setIsRefreshingModels(false);
    }
  };

  /** Saves the session's skills and tools; returns the server's complaint, if any. */
  const handleApplyCustomizations = async (updated: any): Promise<string | null> => {
    if (!currentSession) return 'No session selected.';
    const sessionId = currentSession.id;
    try {
      const res = await fetch(`/api/v1/sessions/${sessionId}/customizations`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updated)
      });
      const data = await res.json();
      if (!res.ok) return data.error || 'Could not save.';
      const apply = (s: Session) => (s.id === sessionId ? { ...s, customizations: data.customizations } : s);
      setCurrentSession(prev => (prev ? apply(prev) : prev));
      setSessions(prev => prev.map(apply));
      return null;
    } catch (err: any) {
      return err?.message || 'Could not reach the server.';
    }
  };

  // A login may have happened in it.
  const terminals = useTerminals(recheckAgents);
  /** Where the session's work is; its branch is checked out there. */
  const workDir = currentSession?.worktree?.path;
  const newTerminal = () => void terminals.create(workDir);

  /** Terminal output on its way into the message being written. */
  const [draft, setDraft] = useState<ChatFile | null>(null);
  const sendOutput = () => {
    const text = terminals.output();
    if (!text) return;
    setIsSettingsOpen(false);
    setDraft({ name: 'terminal-output.txt', text });
  };

  /** The files of the session, for the palette; read each time it opens. */
  const [files, setFiles] = useState<string[]>([]);
  useEffect(() => {
    setFiles([]);
    if (!isPaletteOpen || !currentSession) return;
    const abort = new AbortController();
    fetch(`/api/v1/sessions/${currentSession.id}/worktree/files`, { signal: abort.signal })
      .then(res => (res.ok ? res.json() : { files: [] }))
      .then(data => setFiles(data.files))
      .catch(() => {});
    return () => abort.abort();
  }, [isPaletteOpen, currentSession?.id]);

  const [notifications, setNotificationState] = useState(notificationSetting);
  const toggleNotifications = async () => setNotificationState(await setNotifications(notificationSetting() !== 'on'));

  const showFiles = (tab: FilesView['tab']) => {
    setIsSettingsOpen(false);
    setFilesView({ tab });
  };
  const goal = board?.goal.status;
  const mac = /Mac|iPhone|iPad/.test(navigator.platform);
  // Built only for an open palette; a repository can have thousands of files.
  const commands: Command[] = !isPaletteOpen ? [] : [
    { id: 'terminal-new', label: 'Create new terminal', detail: currentSession ? 'in this session\'s worktree' : undefined, words: 'shell console open', keys: mac ? '⌃⇧`' : 'Ctrl+Shift+`', run: newTerminal },
    ...(currentSession ? [{ id: 'terminal-repo', label: 'Create new terminal in the repository', detail: currentSession.repoPath, words: 'shell console open', run: () => void terminals.create(currentSession.repoPath) }] : []),
    { id: 'terminal-toggle', label: terminals.isOpen ? 'Hide terminal' : 'Show terminal', words: 'toggle panel', keys: mac ? '⌃`' : 'Ctrl+`', run: () => terminals.toggle(workDir) },
    ...(terminals.isOpen ? [{ id: 'terminal-move', label: terminals.layout.position === 'bottom' ? 'Move terminal to the right' : 'Move terminal to the bottom', words: 'side panel dock position', run: terminals.move }] : []),
    ...(terminals.activeId ? [{ id: 'terminal-close', label: 'Close current terminal', words: 'kill end shell', run: () => terminals.close(terminals.activeId!) }] : []),
    ...(currentSession && terminals.activeId ? [{ id: 'terminal-send', label: 'Send terminal output to the team', detail: terminals.hasSelection ? 'the selected text' : 'the last lines', words: 'chat share attach error', run: sendOutput }] : []),
    { id: 'session-new', label: 'New session', words: 'create start', run: () => { setIsSettingsOpen(false); setIsNewSessionOpen(true); } },
    ...(currentSession
      ? [
          { id: 'files-branch', label: 'Show changes on this branch', words: 'diff files', run: () => showFiles('branch') },
          { id: 'files-turn', label: 'Show changes of the last turn', words: 'diff files', run: () => showFiles('turn') },
          { id: 'files-docs', label: 'Read Markdown files', words: 'docs documents', run: () => showFiles('docs') },
          { id: 'board', label: 'Show board', words: 'cards', run: () => { setIsSettingsOpen(false); setFilesView(null); } },
          { id: 'tools', label: 'Skills and MCP servers', words: 'tools customize', run: () => setIsCustomizationsOpen(true) }
        ]
      : []),
    ...(goal === 'running' ? [{ id: 'goal-pause', label: 'Pause goal', words: 'stop', run: () => void boardAction('/pause', 'POST') }] : []),
    ...(goal === 'paused' ? [{ id: 'goal-resume', label: 'Resume goal', words: 'continue', run: () => void boardAction('/resume', 'POST') }] : []),
    { id: 'sidebar', label: isSidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar', words: 'toggle hide show', run: () => setIsSidebarCollapsed(prev => !prev) },
    { id: 'settings', label: 'Open settings', words: 'preferences', run: () => setIsSettingsOpen(true) },
    ...(notifications === 'on' || notifications === 'off' ? [{ id: 'notifications', label: notifications === 'on' ? 'Turn off notifications' : 'Turn on notifications', words: 'alerts notify', run: () => void toggleNotifications() }] : []),
    { id: 'recheck', label: 'Re-check agent CLIs and models', words: 'refresh login status', run: () => void handleRefreshModels() },
    ...sessions.filter(s => s.id !== currentSession?.id).map(s => ({ id: s.id, label: `Go to ${s.name}`, detail: s.worktree?.branch, words: 'session switch open', run: () => { setIsSettingsOpen(false); void selectSession(s); } })),
    ...files.map(file => {
      const cut = file.lastIndexOf('/') + 1;
      return { id: `file:${file}`, label: file.slice(cut), detail: file.slice(0, cut) || undefined, words: 'file', onlyFound: true, run: () => { setIsSettingsOpen(false); setFilesView({ tab: 'docs', doc: { path: file } }); } };
    })
  ];

  // Before anything else sees the key: a focused terminal would take it for its shell.
  const shortcuts = useRef<(event: KeyboardEvent) => boolean>(() => false);
  shortcuts.current = event => {
    if ((event.metaKey || event.ctrlKey) && event.shiftKey && !event.altKey && (event.code === 'KeyP' || event.key.toLowerCase() === 'p')) setIsPaletteOpen(prev => !prev);
    else if (event.ctrlKey && !event.metaKey && !event.altKey && (event.code === 'Backquote' || event.key === '`' || event.key === '~')) event.shiftKey ? newTerminal() : terminals.toggle(workDir);
    else return false;
    return true;
  };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!shortcuts.current(event)) return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  const handleMergeWorktree = async (sessionId: string) => {
    try {
      const res = await fetch(`/api/v1/sessions/${sessionId}/worktree/merge`, { method: 'POST' });
      return await res.json();
    } catch (err: any) {
      return { success: false, message: err.message };
    }
  };

  const handlePushWorktree = async (sessionId: string) => {
    try {
      const res = await fetch(`/api/v1/sessions/${sessionId}/worktree/push`, { method: 'POST' });
      return await res.json();
    } catch (err: any) {
      return { success: false, message: err.message };
    }
  };

  const handleDiscardWorktree = async (sessionId: string) => {
    try {
      const res = await fetch(`/api/v1/sessions/${sessionId}/worktree/discard`, { method: 'POST' });
      return await res.json();
    } catch (err: any) {
      return { success: false, message: err.message };
    }
  };

  /** On phones the sidebar is a drawer, and any choice made in it closes the drawer. */
  const renderSidebar = (asDrawer: boolean) => {
    const closeDrawer = () => asDrawer && setIsMobileNavOpen(false);
    return (
      <Sidebar
        sessions={sessions}
        currentSession={currentSession}
        unseen={unseen}
        onSelectSession={(session) => {
          setIsSettingsOpen(false);
          selectSession(session);
          closeDrawer();
        }}
        onOpenNewSession={() => {
          setIsSettingsOpen(false);
          setIsNewSessionOpen(true);
          closeDrawer();
        }}
        onOpenSettings={() => {
          setIsSettingsOpen(true);
          closeDrawer();
        }}
        isSettingsOpen={isSettingsOpen}
        onDeleteSession={handleDeleteSession}
        onDeleteMultipleSessions={handleDeleteMultipleSessions}
        isCollapsed={asDrawer ? false : isSidebarCollapsed}
        onToggleCollapse={asDrawer ? closeDrawer : () => setIsSidebarCollapsed(prev => !prev)}
        agentHealth={agentHealth}
      />
    );
  };

  return (
    <div className="flex h-dvh w-full bg-ink-25 text-ink-900 overflow-hidden font-sans">
      {/* Sidebar: fixed on wider screens, a drawer on phones */}
      <div className="hidden md:flex h-full">{renderSidebar(false)}</div>
      {isMobileNavOpen && (
        <div className="md:hidden fixed inset-0 z-40 flex">
          {renderSidebar(true)}
          <button aria-label="Close menu" className="flex-1 bg-black/70" onClick={() => setIsMobileNavOpen(false)} />
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col h-full overflow-hidden">
        {/* Top Header */}
        <TopBar
          currentSession={currentSession || undefined}
          costSummary={costSummary}
          onOpenNewSession={() => {
            setIsSettingsOpen(false);
            setIsNewSessionOpen(true);
          }}
          onOpenCustomizations={() => setIsCustomizationsOpen(true)}
          onRefreshModels={handleRefreshModels}
          isRefreshingModels={isRefreshingModels}
          availableModels={availableModels}
          agentHealth={agentHealth}
          failingClis={Object.fromEntries(Object.values(board?.peers || {}).filter(p => p.removed).map(p => [p.harness, p.removed!.reason]))}
          onOpenTerminal={cmd => (cmd ? void terminals.create(undefined, cmd) : terminals.toggle(workDir))}
          isTerminalOpen={terminals.isOpen}
          onToggleSidebar={() => setIsSidebarCollapsed(prev => !prev)}
          isSidebarCollapsed={isSidebarCollapsed}
          onOpenSettings={() => setIsSettingsOpen(prev => !prev)}
          onOpenNav={() => setIsMobileNavOpen(true)}
          onToggleFiles={
            currentSession
              ? () => {
                  setFilesView(prev => (prev && !isSettingsOpen ? null : prev || { tab: 'branch' }));
                  setIsSettingsOpen(false);
                }
              : undefined
          }
          isFilesOpen={!!filesView && !isSettingsOpen}
        />

        {isOffline && (
          <div role="status" className="px-4 py-1.5 bg-butter-50 border-b border-ink-200 text-[12px] text-butter-700">Lost the connection to Smith. Trying again…</div>
        )}

        {/* View Switcher: App Settings or Single Goal Chat Interface */}
        <div className={`flex-1 min-h-0 flex flex-col ${terminals.layout.position === 'right' ? 'md:flex-row' : ''}`}>
        {isSettingsOpen ? (
          <SettingsView
            onClose={() => setIsSettingsOpen(false)}
            notifications={notifications}
            onToggleNotifications={toggleNotifications}
            onSaved={() => {
              fetchHealth();
              fetchModels();
            }}
          />
        ) : (
          <main className="flex-1 min-w-0 min-h-0 overflow-hidden flex flex-col">
            <GoalChat
              currentSession={currentSession}
              messages={chatMessages}
              board={board}
              log={boardLog}
              runningTurns={runningTurns}
              recentTurns={recentTurns}
              isSending={isSending}
              onSendGoal={handleSendGoal}
              onStopGoal={handleStopGoal}
              onPlan={handlePlan}
              onAnswerCard={handleAnswerCard}
              onSetReviewMode={handleSetReviewMode}
              onPause={() => boardAction('/pause', 'POST')}
              onResume={() => boardAction('/resume', 'POST')}
              onWaiveReviews={() => boardAction('/reviews/waive', 'POST')}
              onCancelTurn={turnId => boardAction(`/turns/${turnId}/cancel`, 'POST')}
              onSetMinTier={handleSetMinTier}
              onMergeWorktree={handleMergeWorktree}
              onPushWorktree={handlePushWorktree}
              onDiscardWorktree={handleDiscardWorktree}
              onOpenNewSession={() => setIsNewSessionOpen(true)}
              filesView={filesView}
              onFilesView={setFilesView}
              draft={draft}
              onDraftTaken={() => setDraft(null)}
              comments={currentSession ? comments[currentSession.id] : undefined}
              onComments={list => currentSession && setComments(prev => ({ ...prev, [currentSession.id]: list }))}
              onSendComments={handleSendComments}
            />
          </main>
        )}
        <TerminalPanel state={terminals} onNew={newTerminal} onSend={currentSession ? sendOutput : undefined} />
        </div>
      </div>

      {/* Overlay Modals & Drawers */}
      <NewSessionModal
        isOpen={isNewSessionOpen}
        onClose={() => setIsNewSessionOpen(false)}
        availableModels={availableModels}
        agentHealth={agentHealth}
        onCreateSession={handleCreateSession}
      />

      {isPaletteOpen && <CommandPalette commands={commands} onClose={() => setIsPaletteOpen(false)} />}

      <StartupProgressModal
        isOpen={isStartupModalOpen}
        onDismiss={() => setIsStartupModalOpen(false)}
        agentHealth={agentHealth}
        sessionsLoaded={sessionsLoaded}
        sessionsCount={sessions.length}
      />

      {currentSession && (
        <CustomizationsDrawer
          isOpen={isCustomizationsOpen}
          onClose={() => setIsCustomizationsOpen(false)}
          sessionId={currentSession.id}
          repoPath={currentSession.repoPath}
          onCatalogChanged={() => refreshManagedState(currentSession.id)}
          customizations={currentSession.customizations}
          workers={currentSession.agents}
          allSkills={allSkills}
          allMCPs={allMCPs}
          availableModels={availableModels}
          agentHealth={agentHealth}
          onApplyChanges={handleApplyCustomizations}
        />
      )}
    </div>
  );
};
