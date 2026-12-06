import { Suspense, createContext, lazy, useCallback, useContext, useRef, useState, type ReactNode } from 'react';
import { SquareTerminal, X } from 'lucide-react';
import { useAuth } from './auth';
import { useI18n } from './i18n';
import { DockSection, dockPanelClass } from '../components/MinimizedDock';
import {
  closeHostTerminal,
  emptyHostTerminalWorkspace,
  hostTerminalTone,
  minimizeHostTerminal,
  minimizedHostTerminals,
  openHostTerminal as openSession,
  restoreHostTerminal,
  setHostTerminalStatus,
  type HostTerminalHost,
  type HostTerminalStatus,
  type HostTerminalWorkspace,
} from './hostTerminalState';
const TerminalModal = lazy(() => import('../components/TerminalModal').then((module) => ({ default: module.TerminalModal })));

interface HostTerminalContext {
  openHostTerminal: (host: HostTerminalHost) => void;
}

const Context = createContext<HostTerminalContext>({ openHostTerminal: () => {} });

export function useHostTerminals() {
  return useContext(Context);
}

const toneClass = {
  ok: 'bg-emerald-500',
  pending: 'bg-amber-400 animate-pulse',
  off: 'bg-slate-400 dark:bg-slate-500',
  error: 'bg-rose-500',
} as const;

export function HostTerminalProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  // 切换账号时卸载全部终端，会话随之断开。
  return <HostTerminalWorkspaceProvider key={user?.id || 'anonymous'}>{children}</HostTerminalWorkspaceProvider>;
}

function HostTerminalWorkspaceProvider({ children }: { children: ReactNode }) {
  const { tr } = useI18n();
  const { isAdmin } = useAuth();
  const [workspace, setWorkspace] = useState<HostTerminalWorkspace>(emptyHostTerminalWorkspace);
  const sequence = useRef(0);

  const openHostTerminal = useCallback((host: HostTerminalHost) => {
    sequence.current += 1;
    const id = `host-terminal-${sequence.current}`;
    setWorkspace((state) => openSession(state, host, id));
  }, []);
  const minimize = useCallback(() => setWorkspace(minimizeHostTerminal), []);
  const restore = useCallback((id: string) => setWorkspace((state) => restoreHostTerminal(state, id)), []);
  const close = useCallback((id: string) => setWorkspace((state) => closeHostTerminal(state, id)), []);
  const updateStatus = useCallback((id: string, status: HostTerminalStatus) => setWorkspace((state) => setHostTerminalStatus(state, id, status)), []);

  const statusLabel = (status: HostTerminalStatus) =>
    status === 'connected'
      ? tr('已连接', 'Connected')
      : status === 'closed'
      ? tr('已断开', 'Disconnected')
      : status === 'failed'
      ? tr('连接失败', 'Failed')
      : status === 'password'
      ? tr('等待密码验证', 'Waiting for password')
      : tr('连接中', 'Connecting');

  const sessions = isAdmin ? workspace.sessions : [];
  const minimized = isAdmin ? minimizedHostTerminals(workspace) : [];

  return (
    <Context.Provider value={{ openHostTerminal }}>
      {children}
      {sessions.length > 0 && (
        <Suspense fallback={null}>
          {sessions.map((session) => (
            <TerminalModal
              key={session.id}
              open
              host={session.host}
              minimized={workspace.activeId !== session.id}
              onMinimize={minimize}
              onClose={() => close(session.id)}
              onStatusChange={(status) => updateStatus(session.id, status)}
            />
          ))}
        </Suspense>
      )}
      {minimized.length > 0 && (
        <DockSection id="host-terminals">
          <aside aria-label={tr('最小化的主机终端', 'Minimized host terminals')} className={dockPanelClass}>
            <div className="flex items-center justify-between px-2 py-1 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
              <span>{tr('主机终端', 'Host terminals')}</span>
              <span>{minimized.length}</span>
            </div>
            {minimized.map((session) => {
              const { name, address } = session.host;
              const status = statusLabel(session.status);
              return (
                <div key={session.id} className="flex items-center rounded-xl border border-slate-200 bg-slate-50 transition hover:border-indigo-300 dark:border-slate-700 dark:bg-slate-800 dark:hover:border-indigo-500/60">
                  <button
                    type="button"
                    onClick={() => restore(session.id)}
                    aria-label={tr(`恢复终端：${name}`, `Restore terminal: ${name}`)}
                    title={`${name} · ${address} · ${status}`}
                    className="flex min-w-0 flex-1 items-center gap-2 px-3 py-2.5 text-left"
                  >
                    <span className="relative shrink-0">
                      <SquareTerminal aria-hidden="true" className="h-4 w-4 text-slate-500 dark:text-slate-400" />
                      <span aria-hidden="true" className={`absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full ring-2 ring-slate-50 dark:ring-slate-800 ${toneClass[hostTerminalTone(session.status)]}`} />
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate text-xs font-semibold text-slate-800 dark:text-slate-100">{name}</span>
                      <span className="block truncate text-[10px] text-slate-500 dark:text-slate-400">{status} · {address}</span>
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => close(session.id)}
                    aria-label={tr(`关闭终端：${name}`, `Close terminal: ${name}`)}
                    title={tr('关闭并断开会话', 'Close and disconnect')}
                    className="mr-1 rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/10"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              );
            })}
          </aside>
        </DockSection>
      )}
    </Context.Provider>
  );
}
