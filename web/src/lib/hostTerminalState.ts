// 主机 SSH 终端工作区：会话只存在于内存中（WebSocket 无法跨刷新保留），
// 一次只展开一个终端，其余收在右侧停靠区，关闭即断开会话。
export interface HostTerminalHost {
  id: string;
  name: string;
  address: string;
}

export type HostTerminalStatus = 'connecting' | 'ticket' | 'password' | 'ws' | 'connected' | 'closed' | 'failed';

export interface HostTerminalSession {
  id: string;
  host: HostTerminalHost;
  status: HostTerminalStatus;
}

export interface HostTerminalWorkspace {
  sessions: HostTerminalSession[];
  activeId: string | null;
}

export type HostTerminalTone = 'ok' | 'pending' | 'off' | 'error';

export const emptyHostTerminalWorkspace = (): HostTerminalWorkspace => ({ sessions: [], activeId: null });

/** 组装终端头部显示的 SSH 地址，IPv6 主机加方括号。 */
export function hostTerminalAddress(node: { host: unknown; ssh_user?: unknown; ssh_port?: unknown }): string {
  const host = String(node.host ?? '');
  const address = host.includes(':') ? `[${host}]` : host;
  return `${node.ssh_user ?? ''}@${address}:${node.ssh_port ?? ''}`;
}

/** 打开主机终端：同一主机已有会话时直接展开它，否则新建会话并展开。 */
export function openHostTerminal(state: HostTerminalWorkspace, host: HostTerminalHost, id: string): HostTerminalWorkspace {
  const existing = state.sessions.find((session) => session.host.id === host.id);
  if (existing) {
    return {
      sessions: state.sessions.map((session) => (session.id === existing.id ? { ...session, host: { ...host } } : session)),
      activeId: existing.id,
    };
  }
  return { sessions: [...state.sessions, { id, host: { ...host }, status: 'connecting' }], activeId: id };
}

export function minimizeHostTerminal(state: HostTerminalWorkspace): HostTerminalWorkspace {
  return state.activeId === null ? state : { ...state, activeId: null };
}

export function restoreHostTerminal(state: HostTerminalWorkspace, id: string): HostTerminalWorkspace {
  return state.sessions.some((session) => session.id === id) ? { ...state, activeId: id } : state;
}

export function closeHostTerminal(state: HostTerminalWorkspace, id: string): HostTerminalWorkspace {
  const sessions = state.sessions.filter((session) => session.id !== id);
  if (sessions.length === state.sessions.length) return state;
  return { sessions, activeId: state.activeId === id ? null : state.activeId };
}

export function setHostTerminalStatus(state: HostTerminalWorkspace, id: string, status: HostTerminalStatus): HostTerminalWorkspace {
  const index = state.sessions.findIndex((session) => session.id === id);
  if (index < 0 || state.sessions[index].status === status) return state;
  const sessions = [...state.sessions];
  sessions[index] = { ...sessions[index], status };
  return { ...state, sessions };
}

/** 停靠区中的终端：未展开的会话，保持打开顺序。 */
export function minimizedHostTerminals(state: HostTerminalWorkspace): HostTerminalSession[] {
  return state.sessions.filter((session) => session.id !== state.activeId);
}

export function hostTerminalTone(status: HostTerminalStatus): HostTerminalTone {
  if (status === 'connected') return 'ok';
  if (status === 'closed') return 'off';
  if (status === 'failed') return 'error';
  return 'pending';
}
