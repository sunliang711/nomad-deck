import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  Bell,
  Check,
  CheckCircle2,
  Copy,
  Info,
  Mail,
  RefreshCw,
  Search,
  Trash2,
  XCircle,
} from 'lucide-react';
import { apiGet, apiPost, fmtTime } from '../lib/api';
import { useAuth } from '../lib/auth';
import { copyText } from '../lib/clipboard';
import { useI18n } from '../lib/i18n';
import { type Locale } from '../lib/locale';
import { Drawer } from './Drawer';
import { Badge, Button, EmptyState, ErrorAlert, LoadingState } from './UI';
import { allowNavigation } from './ConfirmDialog';
import { useToast, type ToastHistoryItem } from './Toast';

export interface ServerNotificationItem {
  id: string;
  event_key: string;
  severity: 'critical' | 'warning' | 'recovery' | 'info' | string;
  title: string;
  body: string;
  resource_type: string;
  resource_id: string;
  resource_name: string;
  delivery_status: 'sent' | 'failed' | 'disabled' | 'filtered' | string;
  delivery_error?: string;
  recipients?: string[];
  read_at?: string | null;
  created_at?: string | null;
}

function formatHistoryTime(ts: number, locale: Locale): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '-';
  const loc = locale === 'en' ? 'en-US' : 'zh-CN';
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) {
    return d.toLocaleTimeString(loc, { hour12: false });
  }
  return `${d.getMonth() + 1}/${d.getDate()} ${d.toLocaleTimeString(loc, { hour12: false })}`;
}

export function NotificationDrawer({
  onClose,
  labelForPath,
  onUnreadChange,
}: {
  onClose: () => void;
  labelForPath: (path: string, locale?: Locale) => string;
  onUnreadChange?: (unreadCount: number, unreadAlertCount: number) => void;
}) {
  const { isAdmin } = useAuth();
  const { locale, tr } = useI18n();
  const navigate = useNavigate();
  const { history, unreadCount: localUnreadCount, markHistoryRead, clearHistory, removeHistoryItem } = useToast();

  const [tab, setTab] = useState<'server' | 'local'>('server');
  const [localFilter, setLocalFilter] = useState<'all' | 'error'>('all');
  const [serverFilter, setServerFilter] = useState<'all' | 'alerts' | 'recovery'>('all');
  const [serverQuery, setServerQuery] = useState('');
  const [serverItems, setServerItems] = useState<ServerNotificationItem[]>([]);
  const [serverUnread, setServerUnread] = useState(0);
  const [serverUnreadAlerts, setServerUnreadAlerts] = useState(0);
  const [nextBefore, setNextBefore] = useState('');
  const [serverLoading, setServerLoading] = useState(true);
  const [serverLoadingMore, setServerLoadingMore] = useState(false);
  const [serverErr, setServerErr] = useState('');
  const [markingRead, setMarkingRead] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const reqSeq = useRef(0);

  const loadServer = useCallback(
    async (opts?: { before?: string; append?: boolean; qOverride?: string; severityOverride?: 'all' | 'alerts' | 'recovery' }) => {
      const seq = ++reqSeq.current;
      const append = Boolean(opts?.append);
      if (append) setServerLoadingMore(true);
      else setServerLoading(true);
      setServerErr('');
      try {
        const params = new URLSearchParams();
        params.set('limit', '30');
        const sev = opts?.severityOverride ?? serverFilter;
        if (sev === 'alerts') params.set('severity', 'alerts');
        else if (sev === 'recovery') params.set('severity', 'recovery');
        const q = (opts?.qOverride ?? serverQuery).trim();
        if (q) params.set('q', q);
        if (opts?.before) params.set('before', opts.before);
        const res = await apiGet(`/api/v1/notifications?${params.toString()}`);
        if (seq !== reqSeq.current) return;
        const rows: ServerNotificationItem[] = res.notifications || [];
        setServerItems((prev) => (append ? [...prev, ...rows] : rows));
        setNextBefore(res.next_before || '');
        const total = Number(res.unread_count ?? 0);
        const alerts = Number(res.unread_alert_count ?? 0);
        setServerUnread(total);
        setServerUnreadAlerts(alerts);
        onUnreadChange?.(total, alerts);
      } catch (ex: any) {
        if (seq === reqSeq.current) {
          setServerErr(ex?.message || tr('加载系统告警记录失败', 'Failed to load system alerts'));
        }
      } finally {
        if (seq === reqSeq.current) {
          setServerLoading(false);
          setServerLoadingMore(false);
        }
      }
    },
    [serverFilter, serverQuery, onUnreadChange, tr],
  );

  useEffect(() => {
    void loadServer();
  }, [serverFilter]);

  const markAllServerRead = async () => {
    if (!isAdmin || markingRead || serverUnread === 0) return;
    setMarkingRead(true);
    try {
      await apiPost('/api/v1/notifications/read', {});
      const nowIso = new Date().toISOString();
      setServerItems((prev) => prev.map((item) => (item.read_at ? item : { ...item, read_at: nowIso })));
      setServerUnread(0);
      setServerUnreadAlerts(0);
      onUnreadChange?.(0, 0);
    } catch (ex: any) {
      setServerErr(ex?.message || tr('标记已读失败', 'Failed to mark notifications read'));
    } finally {
      setMarkingRead(false);
    }
  };

  const markOneServerRead = async (item: ServerNotificationItem) => {
    if (!isAdmin || item.read_at) return;
    try {
      const res = await apiPost(`/api/v1/notifications/${encodeURIComponent(item.id)}/read`, {});
      const nowIso = new Date().toISOString();
      setServerItems((prev) => prev.map((x) => (x.id === item.id ? { ...x, read_at: nowIso } : x)));
      const total = Number(res.unread_count ?? Math.max(0, serverUnread - 1));
      const alerts = Number(res.unread_alert_count ?? serverUnreadAlerts);
      setServerUnread(total);
      setServerUnreadAlerts(alerts);
      onUnreadChange?.(total, alerts);
    } catch {
      // Non-blocking inline read marker.
    }
  };

  const errorCount = history.filter((item) => item.kind === 'error').length;
  const visibleLocal = localFilter === 'error' ? history.filter((item) => item.kind === 'error') : history;

  const copyPayload = async (id: string, text: string) => {
    try {
      await copyText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1500);
    } catch {
      // Clipboard unsupported; ignore silently inside notification drawer.
    }
  };

  const handleCopyLocal = (item: ToastHistoryItem) => {
    const body = item.details?.length ? `${item.text}\n${item.details.join('\n')}` : item.text;
    void copyPayload(item.id, body);
  };

  const handleCopyServer = (item: ServerNotificationItem) => {
    const body = item.body ? `${item.title}\n\n${item.body}` : item.title;
    void copyPayload(item.id, body);
  };

  const handleJump = async (path: string) => {
    if (!path) return;
    if (!(await allowNavigation())) return;
    onClose();
    navigate(path);
  };

  const deliveryBadge = (item: ServerNotificationItem) => {
    switch (item.delivery_status) {
      case 'sent':
        return <Badge tone="green">{tr('邮件已发送', 'Email Sent')}</Badge>;
      case 'failed':
        return <Badge tone="red">{tr('邮件发送失败', 'Email Failed')}</Badge>;
      case 'filtered':
        return <Badge tone="neutral">{tr('仅系统留存（邮件规则关闭）', 'Recorded (Rule Off)')}</Badge>;
      default:
        return <Badge tone="neutral">{tr('仅系统留存（未配邮件）', 'Recorded (No SMTP)')}</Badge>;
    }
  };

  return (
    <Drawer
      title={
        <>
          <Bell className="h-4 w-4 text-indigo-500 shrink-0" />
          <span>{tr('告警与消息中心', 'Alerts & Notifications')}</span>
        </>
      }
      subtitle={
        tab === 'server'
          ? tr('持久化保存服务端巡检告警、邮件发送内容与恢复记录（支持搜索）。', 'Server-persisted health alerts, outbound email bodies, and recovery events.')
          : tr('仅保存在当前浏览器本地（最多 80 条），退出登录后自动清除。', 'Stored locally in this browser only (up to 80 items) and cleared on sign out.')
      }
      width="lg"
      onClose={onClose}
      headerExtra={
        <div className="flex items-center gap-1.5">
          {tab === 'server' ? (
            <>
              <Button size="sm" onClick={() => void loadServer()} loading={serverLoading}>
                <RefreshCw className="h-3.5 w-3.5" />
                <span>{tr('刷新', 'Refresh')}</span>
              </Button>
              {isAdmin && serverUnread > 0 && (
                <Button size="sm" onClick={() => void markAllServerRead()} loading={markingRead}>
                  {tr('全部已读', 'Mark All Read')}
                </Button>
              )}
            </>
          ) : (
            <>
              {localUnreadCount > 0 && (
                <Button size="sm" onClick={markHistoryRead}>
                  {tr('全部已读', 'Mark All Read')}
                </Button>
              )}
              {history.length > 0 && (
                <Button size="sm" onClick={clearHistory}>
                  {tr('清空', 'Clear')}
                </Button>
              )}
            </>
          )}
        </div>
      }
      footer={
        <Button size="sm" variant="primary" onClick={onClose}>
          {tr('关闭', 'Close')}
        </Button>
      }
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-200 pb-3 dark:border-slate-800">
          <button
            type="button"
            onClick={() => setTab('server')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              tab === 'server'
                ? 'bg-indigo-600 text-white'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
            }`}
          >
            <Mail className="h-3.5 w-3.5" />
            <span>{tr('系统告警与通知', 'System Alerts')}</span>
            {serverUnread > 0 && (
              <span
                className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${
                  tab === 'server'
                    ? 'bg-white/20 text-white'
                    : serverUnreadAlerts > 0
                      ? 'bg-rose-600 text-white'
                      : 'bg-indigo-600 text-white'
                }`}
              >
                {serverUnread}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setTab('local')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              tab === 'local'
                ? 'bg-indigo-600 text-white'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
            }`}
          >
            <Bell className="h-3.5 w-3.5" />
            <span>{tr('本地操作消息', 'Local Toasts')}</span>
            {localUnreadCount > 0 && (
              <span className="rounded-full bg-indigo-500/20 px-1.5 py-0.5 text-[10px] font-semibold">
                {localUnreadCount}
              </span>
            )}
          </button>
        </div>

        {tab === 'server' ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {[
                  { id: 'all', label: tr('全部', 'All') },
                  { id: 'alerts', label: tr('告警与异常', 'Alerts & Warnings') },
                  { id: 'recovery', label: tr('恢复通知', 'Recoveries') },
                ].map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setServerFilter(f.id as typeof serverFilter)}
                    className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                      serverFilter === f.id
                        ? f.id === 'alerts'
                          ? 'bg-rose-600 text-white'
                          : f.id === 'recovery'
                            ? 'bg-emerald-600 text-white'
                            : 'bg-indigo-600 text-white'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>

              <div className="relative w-full sm:w-56">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={serverQuery}
                  onChange={(e) => setServerQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void loadServer();
                  }}
                  placeholder={tr('搜索主机、IP、Job 或内容（回车）…', 'Search host, IP, job, or body...')}
                  className="w-full rounded-lg border border-slate-200 bg-white py-1 pl-8 pr-2.5 text-xs text-slate-800 placeholder:text-slate-400 focus:border-indigo-400 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                />
              </div>
            </div>

            <ErrorAlert message={serverErr} onClose={() => setServerErr('')} />

            {serverLoading && serverItems.length === 0 ? (
              <LoadingState label={tr('正在加载告警记录…', 'Loading system alerts...')} />
            ) : serverItems.length === 0 ? (
              <EmptyState
                icon={<Mail className="h-6 w-6" />}
                title={tr('暂无系统告警记录', 'No System Alerts')}
                description={tr('当集群巡检、Job 巡检、证书临期、磁盘预警或审计告警触发时，邮件与告警详情会留存在这里。', 'Health checks, job alerts, certificate warnings, disk alerts, and outbound email details are persisted here.')}
              />
            ) : (
              <div className="space-y-2.5">
                {serverItems.map((item) => {
                  const isUnread = !item.read_at;
                  const Icon =
                    item.severity === 'critical'
                      ? XCircle
                      : item.severity === 'warning'
                        ? AlertTriangle
                        : item.severity === 'recovery'
                          ? CheckCircle2
                          : Info;
                  const toneCls =
                    item.severity === 'critical' || item.delivery_status === 'failed'
                      ? 'border-rose-200/80 bg-rose-50/50 dark:border-rose-500/25 dark:bg-rose-500/10'
                      : item.severity === 'warning'
                        ? 'border-amber-200/80 bg-amber-50/50 dark:border-amber-500/25 dark:bg-amber-500/10'
                        : item.severity === 'recovery'
                          ? 'border-emerald-200/80 bg-emerald-50/50 dark:border-emerald-500/25 dark:bg-emerald-500/10'
                          : 'border-slate-200 bg-slate-50/60 dark:border-slate-800 dark:bg-slate-950/40';
                  const iconCls =
                    item.severity === 'critical' || item.delivery_status === 'failed'
                      ? 'text-rose-600 dark:text-rose-400'
                      : item.severity === 'warning'
                        ? 'text-amber-600 dark:text-amber-400'
                        : item.severity === 'recovery'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-indigo-600 dark:text-indigo-400';

                  return (
                    <div key={item.id} className={`rounded-xl border p-3 text-xs ${toneCls}`}>
                      <div className="flex items-start gap-2.5">
                        <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${iconCls}`} />
                        <div className="min-w-0 flex-1 space-y-2">
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="font-semibold text-slate-900 dark:text-slate-100 break-words leading-5">
                              {isUnread && (
                                <span
                                  aria-label={tr('未读', 'Unread')}
                                  className="mr-1.5 inline-block h-1.5 w-1.5 rounded-full bg-rose-500 align-middle"
                                />
                              )}
                              {item.title}
                            </div>
                            <div className="shrink-0">{deliveryBadge(item)}</div>
                          </div>

                          {item.body && (
                            <pre className="whitespace-pre-wrap break-words rounded-lg border border-slate-200/80 bg-white/80 p-2.5 font-mono text-[11px] leading-relaxed text-slate-700 dark:border-slate-800 dark:bg-slate-900/70 dark:text-slate-200 max-h-48 overflow-y-auto">
                              {item.body}
                            </pre>
                          )}

                          {item.delivery_error && (
                            <div className="rounded-lg bg-rose-100/70 px-2.5 py-1.5 text-[11px] text-rose-700 dark:bg-rose-500/15 dark:text-rose-300 break-words">
                              {tr('发信失败原因：', 'Delivery error: ')}
                              {item.delivery_error}
                            </div>
                          )}

                          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono">{fmtTime(item.created_at, locale)}</span>
                              {item.recipients && item.recipients.length > 0 && (
                                <span className="truncate max-w-[240px]" title={item.recipients.join(', ')}>
                                  · {tr('收件人', 'To')}: {item.recipients.join(', ')}
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-2">
                              {isAdmin && isUnread && (
                                <button
                                  type="button"
                                  onClick={() => void markOneServerRead(item)}
                                  className="text-indigo-600 hover:underline dark:text-indigo-400"
                                >
                                  {tr('标为已读', 'Mark Read')}
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => handleCopyServer(item)}
                                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-slate-500 hover:bg-slate-200/70 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                              >
                                {copiedId === item.id ? (
                                  <>
                                    <Check className="h-3 w-3 text-emerald-500" />
                                    <span>{tr('已复制', 'Copied')}</span>
                                  </>
                                ) : (
                                  <>
                                    <Copy className="h-3 w-3" />
                                    <span>{tr('复制', 'Copy')}</span>
                                  </>
                                )}
                              </button>
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}

                {nextBefore && (
                  <div className="pt-1 text-center">
                    <Button
                      size="sm"
                      loading={serverLoadingMore}
                      onClick={() => void loadServer({ before: nextBefore, append: true })}
                    >
                      <span>{tr('加载更早记录', 'Load Older')}</span>
                    </Button>
                  </div>
                )}
              </div>
            )}
          </>
        ) : (
          <>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setLocalFilter('all')}
                className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                  localFilter === 'all'
                    ? 'bg-indigo-600 text-white'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
                }`}
              >
                {tr('全部', 'All')} ({history.length})
              </button>
              <button
                type="button"
                onClick={() => setLocalFilter('error')}
                className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                  localFilter === 'error'
                    ? 'bg-rose-600 text-white'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
                }`}
              >
                {tr('仅异常', 'Errors Only')} ({errorCount})
              </button>
            </div>

            {visibleLocal.length === 0 ? (
              <EmptyState
                icon={<Bell className="h-6 w-6" />}
                title={localFilter === 'error' ? tr('暂无异常消息', 'No Error Alerts') : tr('暂无历史消息', 'No Notification History')}
                description={
                  localFilter === 'error'
                    ? tr('当前本地缓存中没有记录到错误提示。', 'No error alerts are recorded in local browser history.')
                    : tr('主机探测、集群操作和接口反馈的提示消息会自动缓存在这里。', 'Host probes, cluster operations, and API alerts are cached here automatically.')
                }
              />
            ) : (
              <div className="space-y-2.5">
                {visibleLocal.map((item) => {
                  const Icon =
                    item.kind === 'success' ? CheckCircle2 : item.kind === 'error' ? XCircle : Info;
                  const toneCls =
                    item.kind === 'success'
                      ? 'border-emerald-200/80 bg-emerald-50/50 dark:border-emerald-500/25 dark:bg-emerald-500/10'
                      : item.kind === 'error'
                        ? 'border-rose-200/80 bg-rose-50/50 dark:border-rose-500/25 dark:bg-rose-500/10'
                        : 'border-slate-200 bg-slate-50/60 dark:border-slate-800 dark:bg-slate-950/40';
                  const iconCls =
                    item.kind === 'success'
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : item.kind === 'error'
                        ? 'text-rose-600 dark:text-rose-400'
                        : 'text-indigo-600 dark:text-indigo-400';

                  return (
                    <div key={item.id} className={`rounded-xl border p-3 text-xs ${toneCls}`}>
                      <div className="flex items-start gap-2.5">
                        <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${iconCls}`} />
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex items-start justify-between gap-2">
                            <div className="font-medium text-slate-900 dark:text-slate-100 break-words leading-5">
                              {!item.read && (
                                <span
                                  aria-label={tr('未读', 'Unread')}
                                  className="mr-1.5 inline-block h-1.5 w-1.5 rounded-full bg-indigo-500 align-middle"
                                />
                              )}
                              {item.text}
                            </div>
                            <button
                              type="button"
                              onClick={() => removeHistoryItem(item.id)}
                              aria-label={tr('删除此条消息', 'Delete alert')}
                              className="rounded p-1 text-slate-400 hover:bg-slate-200/70 hover:text-slate-600 dark:hover:bg-slate-800 dark:hover:text-slate-200 shrink-0"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>

                          {item.details && item.details.length > 0 && (
                            <ul className="list-disc space-y-0.5 pl-4 text-slate-600 dark:text-slate-300 leading-5 break-words">
                              {item.details.map((line, i) => (
                                <li key={i}>{line}</li>
                              ))}
                            </ul>
                          )}

                          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                            <div className="flex items-center gap-2">
                              <span className="font-mono">{formatHistoryTime(item.createdAt, locale)}</span>
                              <span>·</span>
                              <button
                                type="button"
                                onClick={() => void handleJump(item.path)}
                                className="text-indigo-600 hover:underline dark:text-indigo-400"
                              >
                                {labelForPath(item.path, locale)}
                              </button>
                            </div>
                            <button
                              type="button"
                              onClick={() => handleCopyLocal(item)}
                              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-slate-500 hover:bg-slate-200/70 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                            >
                              {copiedId === item.id ? (
                                <>
                                  <Check className="h-3 w-3 text-emerald-500" />
                                  <span>{tr('已复制', 'Copied')}</span>
                                </>
                              ) : (
                                <>
                                  <Copy className="h-3 w-3" />
                                  <span>{tr('复制', 'Copy')}</span>
                                </>
                              )}
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>
    </Drawer>
  );
}
