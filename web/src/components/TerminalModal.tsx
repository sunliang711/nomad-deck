import { useEffect, useRef, useState } from 'react';
import { Minus } from 'lucide-react';
import { flushSync } from 'react-dom';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { allocExecPath, createAllocExecTicket } from '../api/nomad.ts';
import { createHostTerminalTicket, hostTerminalPath } from '../api/nodes.ts';
import { ApiError, wsURL } from '../lib/api';
import { useI18n } from '../lib/i18n';
import type { HostTerminalStatus } from '../lib/hostTerminalState';
import { Button, ErrorAlert, Input, Modal } from './ui';

const utf8Encoder = new TextEncoder();

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function strToB64(s: string): string {
  const bytes = utf8Encoder.encode(s);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

type TerminalTarget =
  | { clusterId: string; allocId: string; task: string; command?: string[]; action?: string; host?: never }
  | { host: { id: string; name: string; address: string }; clusterId?: never; allocId?: never; task?: never; command?: never; action?: never };

export function TerminalModal({
  open,
  onClose,
  clusterId,
  allocId,
  task,
  command,
  action,
  title,
  host,
  minimized = false,
  onMinimize,
  onStatusChange,
}: {
  open: boolean;
  onClose: () => void;
  title?: string;
  /** 已最小化：窗口隐藏，会话保持连接。 */
  minimized?: boolean;
  /** 提供后标题栏显示最小化按钮，Escape 也改为最小化。 */
  onMinimize?: () => void;
  onStatusChange?: (status: HostTerminalStatus) => void;
} & TerminalTarget) {
  const { tr } = useI18n();
  const containerRef = useRef<HTMLDivElement>(null);
  const pendingPasswordRef = useRef('');
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const [err, setErr] = useState('');
  const [statusKey, setStatusKey] = useState<HostTerminalStatus>('connecting');
  const [needsHostPassword, setNeedsHostPassword] = useState(false);
  const [closeReason, setCloseReason] = useState('');
  const [revision, setRevision] = useState(0);
  const hostId = host?.id;
  const visible = open && !minimized;
  const statusRef = useRef(onStatusChange);
  statusRef.current = onStatusChange;
  const terminalTitle = title || (host ? tr(`SSH 终端 · ${host.name}`, `SSH Terminal · ${host.name}`) : tr(`交互式终端 (${task})`, `Interactive Terminal (${task})`));

  const statusText =
    statusKey === 'ticket'
      ? tr('正在申请一次性终端票据...', 'Requesting one-time terminal ticket...')
      : statusKey === 'password'
      ? tr('等待密码验证', 'Waiting for password verification')
      : statusKey === 'ws'
      ? hostId ? tr('正在连接主机 SSH...', 'Connecting to host via SSH...') : tr('正在建立 WebSocket 终端...', 'Connecting WebSocket terminal...')
      : statusKey === 'connected'
      ? tr('已连接', 'Connected')
      : statusKey === 'closed'
      ? tr(`已断开 (${closeReason})`, `Disconnected (${closeReason})`)
      : statusKey === 'failed'
      ? tr('失败', 'Failed')
      : tr('连接中...', 'Connecting...');

  useEffect(() => {
    statusRef.current?.(statusKey);
  }, [statusKey]);

  // 恢复窗口后按新尺寸重排并把焦点交回终端；隐藏期间不重排，避免把远端终端缩成极小尺寸。
  useEffect(() => {
    if (!visible) return;
    const frame = requestAnimationFrame(() => {
      const container = containerRef.current;
      if (container && container.clientWidth > 0 && container.clientHeight > 0) fitRef.current?.fit();
      termRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [visible]);

  useEffect(() => {
    if (!open || (!hostId && (!clusterId || !allocId || !task))) return;
    let disposed = false;
    let ready = false;
    let ws: WebSocket | null = null;
    let term: Terminal | null = null;
    let fit: FitAddon | null = null;
    let ro: ResizeObserver | null = null;

    setErr('');
    setCloseReason('');
    setStatusKey('ticket');
    const fitVisible = () => {
      const container = containerRef.current;
      if (container && container.clientWidth > 0 && container.clientHeight > 0) fit?.fit();
    };

    (async () => {
      try {
        const password = pendingPasswordRef.current;
        pendingPasswordRef.current = '';
        const res = hostId
          ? await createHostTerminalTicket(hostId, password ? { current_password: password } : {})
          : await createAllocExecTicket(clusterId!, allocId!, action ? { task: task!, action } : { task: task!, command: command && command.length ? command : ['/bin/sh'] });
        if (disposed || !containerRef.current) return;
        // xterm measures its container synchronously when it opens.
        if (hostId) flushSync(() => setNeedsHostPassword(false));

        term = new Terminal({
          cursorBlink: true,
          fontSize: 13,
          theme: { background: '#020617', foreground: '#e2e8f0' },
        });
        fit = new FitAddon();
        term.loadAddon(fit);
        term.open(containerRef.current);
        termRef.current = term;
        fitRef.current = fit;
        fitVisible();

        setStatusKey('ws');
        ws = new WebSocket(wsURL(hostId ? hostTerminalPath(hostId, res.ticket) : allocExecPath(clusterId!, allocId!, res.ticket)));
        ws.onopen = () => {
          if (disposed) return;
          if (!hostId) {
            ready = true;
            setStatusKey('connected');
          }
          if (term && ws?.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ version: 1, tty_size: { width: term.cols, height: term.rows } }));
          }
        };
        ws.onmessage = (ev) => {
          if (disposed || !term) return;
          if (typeof ev.data === 'string') {
            try {
              const frame = JSON.parse(ev.data);
              if (hostId && frame.ready) {
                ready = true;
                setStatusKey('connected');
                term.focus();
              } else if (frame.stdout?.data) {
                term.write(b64ToBytes(frame.stdout.data));
              } else if (frame.stderr?.data) {
                term.write(b64ToBytes(frame.stderr.data));
              } else if (frame.error) {
                setErr(frame.error);
              }
              return;
            } catch {
              term.write(ev.data);
              return;
            }
          }
          if (ev.data instanceof Blob) {
            void ev.data.text().then((t) => term?.write(t));
          }
        };
        ws.onclose = (ev) => {
          if (disposed) return;
          setCloseReason(String(ev.reason || ev.code));
          setStatusKey('closed');
        };
        ws.onerror = () => {
          if (disposed) return;
          setErr(tr('终端连接出错', 'Terminal connection error'));
        };
        term.onData((d) => {
          if (ready && ws?.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ stdin: { data: strToB64(d) } }));
          }
        });
        term.onResize(({ cols, rows }) => {
          if (ws?.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ tty_size: { width: cols, height: rows } }));
          }
        });
        ro = new ResizeObserver(fitVisible);
        ro.observe(containerRef.current);
      } catch (ex: any) {
        if (disposed) return;
        if (hostId && ex instanceof ApiError && ['terminal_password_required', 'wrong_current_password', 'terminal_password_rate_limited'].includes(ex.code)) {
          setNeedsHostPassword(true);
          setErr(ex.code === 'wrong_current_password'
            ? tr('管理端密码不正确', 'Incorrect management password')
            : ex.code === 'terminal_password_rate_limited'
            ? tr('验证请求过于频繁，请稍后重试', 'Too many verification requests. Try again shortly.')
            : '');
          setStatusKey('password');
          return;
        }
        setNeedsHostPassword(false);
        setErr(ex?.message || tr('无法打开终端', 'Unable to open terminal'));
        setStatusKey('failed');
      }
    })();

    return () => {
      disposed = true;
      ro?.disconnect();
      ws?.close();
      if (termRef.current === term) termRef.current = null;
      if (fitRef.current === fit) fitRef.current = null;
      term?.dispose();
    };
  }, [open, clusterId, allocId, task, action, JSON.stringify(command), hostId, revision]);

  return (
    <Modal
      open={visible}
      keepMounted={Boolean(onMinimize) && open}
      title={terminalTitle}
      onClose={onClose}
      onEscape={onMinimize}
      wide
      resizable={!!hostId}
      headerActions={onMinimize && (
        <button type="button" onClick={onMinimize} aria-label={tr('最小化终端', 'Minimize terminal')} title={tr('最小化，会话保持连接', 'Minimize and keep the session connected')} className="modal-close shrink-0">
          <Minus className="h-4 w-4" />
        </button>
      )}
    >
      <div className={hostId ? 'flex min-h-0 flex-1 flex-col gap-3' : 'space-y-3'}>
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
          <span className="break-all">{host ? host.address : `Allocation: ${allocId}`}</span>
          <span role="status">{tr('状态：', 'Status: ')}{statusText}</span>
          {!needsHostPassword && (err || statusKey === 'closed') && <Button size="sm" onClick={() => setRevision((value) => value + 1)}>{tr('重新连接', 'Reconnect')}</Button>}
        </div>
        <ErrorAlert message={err} />
        {needsHostPassword && (
          <form
            className="shrink-0 space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              const form = event.currentTarget;
              const password = new FormData(form).get('current_password');
              if (typeof password !== 'string' || !password || statusKey === 'ticket') return;
              pendingPasswordRef.current = password;
              form.reset();
              setStatusKey('ticket');
              setRevision((value) => value + 1);
            }}
          >
            <Input
              label={tr('管理端密码', 'Management password')}
              name="current_password"
              type="password"
              autoComplete="current-password"
              autoFocus
              required
              readOnly={statusKey === 'ticket'}
            />
            <Button type="submit" variant="primary" loading={statusKey === 'ticket'}>
              {tr('验证并打开终端', 'Verify and open terminal')}
            </Button>
          </form>
        )}
        <div ref={containerRef} hidden={needsHostPassword} data-terminal-input={hostId ? '' : undefined} className={`h-[420px] w-full overflow-hidden rounded bg-slate-950 p-1${hostId ? ' min-h-0 flex-auto' : ''}`} />
      </div>
    </Modal>
  );
}
