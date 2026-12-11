import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Boxes,
  CheckCircle2,
  ChevronRight,
  Clock,
  FileWarning,
  Info,
  RefreshCw,
  Server,
  Shield,
  ShieldCheck,
} from 'lucide-react';
import { getDashboardSummary } from '../api/dashboard.ts';
import { fmtTime } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { useOpsDrawer } from '../lib/opsDrawer';
import { Badge, Button, Card, EmptyState, ErrorAlert, LoadingState, PageHeader, StatusBadge } from '../components/ui';
import { Drawer } from '../components/Drawer';
import { GettingStarted } from '../components/GettingStarted';
import { formatActionLabel, formatResourceLabel } from '../lib/actionLabels';
import {
  dashboardAttention,
  dashboardClusterPath,
  dashboardClusterStatus,
  type AttentionKind,
  type DashboardAttention,
  type DashboardCluster,
  type DashboardSummary,
} from '../lib/dashboard';

type DashboardDetail =
  | { kind: 'hosts' | 'clusters' | 'certificates' | 'reconcile' | 'attention' }
  | { kind: 'cluster' | 'alert'; id: string };

const entryClass = 'inline-flex items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-medium text-white hover:bg-indigo-700';
const secondaryEntryClass = 'inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-400';

function AttentionIcon({ kind }: { kind: AttentionKind }) {
  const Icon = kind === 'host' || kind === 'clock' ? Server
    : kind === 'vault' || kind === 'certificate' ? ShieldCheck
      : kind === 'reconcile' ? FileWarning
        : kind === 'cluster' ? Boxes
          : kind === 'job' ? Activity
            : kind === 'update' ? Info
              : kind === 'cron' ? Clock : AlertTriangle;
  return <Icon className="h-4 w-4" aria-hidden="true" />;
}

function AttentionBadge({ severity }: { severity: DashboardAttention['severity'] }) {
  const { tr } = useI18n();
  return (
    <Badge tone={severity === 'critical' ? 'red' : severity === 'warning' ? 'amber' : 'blue'}>
      {severity === 'critical' ? tr('紧急', 'Urgent') : severity === 'warning' ? tr('需关注', 'Warning') : tr('建议', 'Tip')}
    </Badge>
  );
}

function AttentionList({ items, onSelect }: { items: DashboardAttention[]; onSelect: (item: DashboardAttention) => void }) {
  return (
    <div className="divide-y divide-slate-100 dark:divide-slate-800">
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          onClick={() => onSelect(item)}
          className="flex w-full items-start gap-3 px-4 py-3.5 text-left transition hover:bg-slate-50 dark:hover:bg-slate-800/50 sm:px-5"
        >
          <span className={`mt-0.5 shrink-0 ${item.severity === 'critical' ? 'text-rose-600 dark:text-rose-400' : item.severity === 'warning' ? 'text-amber-600 dark:text-amber-400' : 'text-indigo-600 dark:text-indigo-400'}`}>
            <AttentionIcon kind={item.kind} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block break-words text-sm font-medium text-slate-900 dark:text-slate-100">{item.title}</span>
            <span className="mt-1 block break-words text-xs leading-relaxed text-slate-500 dark:text-slate-400">{item.description}</span>
          </span>
          <ChevronRight className="mt-1 h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
        </button>
      ))}
    </div>
  );
}

function ClusterRows({ items, onSelect, onNavigate }: {
  items: DashboardCluster[];
  onSelect: (cluster: DashboardCluster) => void;
  onNavigate?: () => void;
}) {
  const { tr } = useI18n();
  return (
    <div className="divide-y divide-slate-100 dark:divide-slate-800">
      {items.map((cluster) => {
        const Icon = cluster.type === 'vault' ? Shield : cluster.type === 'consul' ? Server : Boxes;
        return (
          <div key={cluster.id} className="flex flex-wrap items-center gap-x-3 px-4 py-3 hover:bg-slate-50/80 dark:hover:bg-slate-800/40 sm:px-5">
            <button type="button" onClick={() => onSelect(cluster)} className="group flex min-w-0 flex-1 items-center gap-3 py-1.5 text-left">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-300"><Icon className="h-4 w-4" aria-hidden="true" /></span>
              <span className="min-w-0 flex-1">
                <span className="block break-all text-sm font-semibold text-slate-900 group-hover:text-indigo-600 dark:text-slate-100 dark:group-hover:text-indigo-300">{cluster.name}</span>
                <span className="mt-1 block text-xs text-slate-500 dark:text-slate-400">
                  {cluster.type === 'vault' ? 'Vault' : cluster.type === 'consul' ? 'Consul' : 'Nomad'} · {cluster.mode === 'single' ? tr('单机', 'Single') : tr('高可用', 'HA')}
                  {cluster.maintenance_mode ? ` · ${tr('维护中', 'Maintenance')}` : ''}
                </span>
              </span>
              <StatusBadge value={dashboardClusterStatus(cluster)} />
            </button>
            <Link
              to={cluster.type === 'nomad' && cluster.init_state === 'initialized' ? `/jobs?cluster_id=${encodeURIComponent(cluster.id)}` : dashboardClusterPath(cluster)}
              onClick={onNavigate}
              className={`${secondaryEntryClass} ml-auto py-1.5`}
            >
              {cluster.type === 'nomad' && cluster.init_state === 'initialized' ? tr('运行 Job', 'Run Job') : tr('管理', 'Manage')}
              <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
            </Link>
          </div>
        );
      })}
    </div>
  );
}

function DetailRows({ items }: { items: Array<[string, ReactNode]> }) {
  return (
    <dl className="divide-y divide-slate-100 text-sm dark:divide-slate-800">
      {items.map(([label, value]) => (
        <div key={label} className="flex items-start justify-between gap-5 py-3">
          <dt className="shrink-0 text-slate-500 dark:text-slate-400">{label}</dt>
          <dd className="min-w-0 break-words text-right text-slate-900 dark:text-slate-100">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function DashboardPage() {
  const { locale, tr } = useI18n();
  const [data, setData] = useState<DashboardSummary | null>(null);
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(true);
  const [updatedAt, setUpdatedAt] = useState('');
  const [clusterFilter, setClusterFilter] = useState<'all' | 'nomad' | 'vault' | 'consul'>('all');
  const [activityTab, setActivityTab] = useState<'tasks' | 'audit'>('tasks');
  const [detail, setDetail] = useState<DashboardDetail | null>(null);
  const requestId = useRef(0);
  const { openTask, openTaskList } = useOpsDrawer();

  const load = useCallback(async () => {
    const currentRequest = ++requestId.current;
    setLoading(true);
    setErr('');
    try {
      const res = await getDashboardSummary();
      if (currentRequest !== requestId.current) return;
      setData(res);
      setUpdatedAt(new Date().toISOString());
    } catch (ex: any) {
      if (currentRequest === requestId.current) setErr(ex?.message || tr('加载仪表盘失败', 'Failed to load dashboard'));
    } finally {
      if (currentRequest === requestId.current) setLoading(false);
    }
  }, [tr]);

  useEffect(() => {
    void load();
    return () => { requestId.current++; };
  }, [load]);

  if (loading && !data) return <LoadingState label={tr('正在加载控制面总览...', 'Loading control plane overview...')} />;
  if (!data) return (
    <div className="space-y-5">
      <PageHeader title={tr('总览仪表盘', 'Dashboard')} actions={<Button onClick={() => void load()}><RefreshCw className="h-4 w-4" />{tr('重试', 'Retry')}</Button>} />
      <ErrorAlert message={err} />
    </div>
  );

  const cp = data.control_plane || {};
  const nodes = data.nodes || {};
  const clusters = data.clusters || {};
  const clusterItems = clusters.items || [];
  const certAlerts = data.cert_alerts || [];
  const reconcileTasks = data.pending_reconcile_tasks || [];
  const attention = dashboardAttention(data, locale);
  const urgentCount = attention.filter((item) => item.severity === 'critical').length;
  const visibleClusters = clusterItems.filter((cluster) => clusterFilter === 'all' || cluster.type === clusterFilter);
  const hasHosts = (nodes.total ?? 0) > 0;
  const hasNomad = (clusters.nomad ?? 0) > 0;
  const hasVault = (clusters.vault ?? 0) > 0;
  const hasReadyNomad = clusterItems.some((cluster) => cluster.type === 'nomad' && cluster.init_state === 'initialized' && cluster.health_status === 'healthy');
  const hasReadyVault = clusterItems.some((cluster) => cluster.type === 'vault' && cluster.init_state === 'initialized' && cluster.health_status === 'healthy');
  const recentOps = (data.recent_operations || []).slice(0, 6);
  const recentAudit = (data.recent_audit_logs || []).slice(0, 6);
  const selectedCluster = detail?.kind === 'cluster' ? clusterItems.find((cluster) => cluster.id === detail.id) : undefined;
  const selectedAlert = detail?.kind === 'alert' ? attention.find((item) => item.id === detail.id) : undefined;
  const clusterAttention = selectedCluster ? attention.filter((item) => item.clusterId === selectedCluster.id) : [];
  const certificateAttention = attention.filter((item) => item.kind === 'certificate');
  const minDaysLeft = certAlerts.length ? Math.min(...certAlerts.map((cert) => cert.days_left)) : 0;
  const selectAlert = (item: DashboardAttention) => setDetail({ kind: 'alert', id: item.id });
  const selectCluster = (cluster: DashboardCluster) => setDetail({ kind: 'cluster', id: cluster.id });
  const viewTask = (id: string, title?: string) => { setDetail(null); openTask(id, title); };
  const viewTaskList = () => { setDetail(null); openTaskList(); };
  const detailTitle = detail?.kind === 'hosts' ? tr('托管主机', 'Managed hosts')
    : detail?.kind === 'clusters' ? tr('纳管集群', 'Managed clusters')
      : detail?.kind === 'certificates' ? tr('证书临期预警', 'Certificate alerts')
        : detail?.kind === 'reconcile' ? tr('待核对异常任务', 'Tasks needing reconciliation')
          : detail?.kind === 'attention' ? tr('健康与待办', 'Health & attention')
            : detail?.kind === 'cluster' ? selectedCluster?.name || tr('集群详情', 'Cluster details')
              : selectedAlert?.title || tr('待办详情', 'Attention details');

  const cards = [
    {
      icon: Server, label: tr('托管主机', 'Managed hosts'), value: nodes.total ?? 0, kind: 'hosts' as const,
      sub: tr(`在线 ${nodes.online ?? 0} · 离线 ${nodes.offline ?? 0}`, `Online ${nodes.online ?? 0} · Offline ${nodes.offline ?? 0}`),
      tone: (nodes.offline ?? 0) > 0 ? 'amber' : hasHosts ? 'green' : 'neutral',
    },
    {
      icon: Boxes, label: tr('纳管集群', 'Managed clusters'), value: clusters.total ?? 0, kind: 'clusters' as const,
      sub: `Nomad ${clusters.nomad ?? 0} · Vault ${clusters.vault ?? 0}`, tone: 'indigo',
    },
    {
      icon: ShieldCheck, label: tr('证书临期预警', 'Certificate alerts'), value: certAlerts.length, kind: 'certificates' as const,
      sub: certAlerts.length ? certificateAttention.some((item) => item.severity === 'critical')
        ? tr('存在已过期证书，请及时处理', 'Expired certificates need attention')
        : tr(`最短剩余 ${minDaysLeft} 天`, `Earliest expiry in ${minDaysLeft} day(s)`)
        : (clusters.total ?? 0) > 0 ? tr('当前无临期证书', 'No expiring certificates') : tr('部署集群后自动监控', 'Monitored after cluster deployment'),
      tone: certAlerts.length ? 'amber' : (clusters.total ?? 0) > 0 ? 'green' : 'neutral',
    },
    {
      icon: FileWarning, label: tr('待核对异常任务', 'Tasks needing reconciliation'), value: reconcileTasks.length, kind: 'reconcile' as const,
      sub: reconcileTasks.length ? tr('需要确认远端实际状态', 'Verify the actual remote state') : tr('当前无待核对任务', 'No tasks need reconciliation'),
      tone: reconcileTasks.length ? 'red' : 'neutral',
    },
  ];
  const iconTones: Record<string, string> = {
    green: 'text-emerald-600 bg-emerald-50 dark:text-emerald-300 dark:bg-emerald-500/15',
    amber: 'text-amber-600 bg-amber-50 dark:text-amber-300 dark:bg-amber-500/15',
    red: 'text-rose-600 bg-rose-50 dark:text-rose-300 dark:bg-rose-500/15',
    indigo: 'text-indigo-600 bg-indigo-50 dark:text-indigo-300 dark:bg-indigo-500/15',
    neutral: 'text-slate-500 bg-slate-100 dark:text-slate-400 dark:bg-slate-800',
  };

  return (
    <div className="space-y-5" aria-busy={loading}>
      <PageHeader
        title={tr('总览仪表盘', 'Dashboard')}
        subtitle={
          <span>
            {tr('控制面版本', 'Control plane version')} <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs dark:bg-slate-800">{cp.version || '-'}</code>
            <span className="mx-2">·</span>
            {cp.activated === true ? tr('已激活', 'Activated') : cp.activated === false ? tr('尚未激活', 'Not activated') : tr('状态未获取', 'State unavailable')}
          </span>
        }
        actions={<Button onClick={() => void load()} disabled={loading}><RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /><span>{tr('刷新', 'Refresh')}</span></Button>}
      />
      <ErrorAlert message={err ? `${err}${updatedAt ? tr('（显示上次成功加载的数据）', ' (showing the last successful snapshot)') : ''}` : ''} onClose={() => setErr('')} />

      {/* Critical actionable alerts */}
      {attention.length > 0 ? (
        <div className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 ${urgentCount ? 'border-rose-200 bg-rose-50 text-rose-900 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200' : 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200'}`}>
          <span className="flex items-center gap-2 text-sm">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{tr(`有 ${attention.length} 项需要关注`, `${attention.length} item(s) need attention`)}{urgentCount > 0 && <span>{tr(`，其中 ${urgentCount} 项为紧急异常`, `, including ${urgentCount} urgent issue(s)`)}</span>}</span>
          </span>
          <button type="button" onClick={() => setDetail({ kind: 'attention' })} className="inline-flex items-center gap-1 text-xs font-semibold hover:underline">{tr('查看全部待办', 'View all attention items')}<ArrowRight className="h-3.5 w-3.5" aria-hidden="true" /></button>
        </div>
      ) : (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-200/70 bg-emerald-50/70 px-4 py-3 text-sm text-emerald-800 dark:border-emerald-500/25 dark:bg-emerald-500/10 dark:text-emerald-300"><CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />{tr('当前没有待处理预警', 'No alerts need attention')}</div>
      )}

      {/* Unified onboarding / ready banner */}
      {(!hasHosts || !hasReadyNomad) && <GettingStarted hasHosts={hasHosts} hasNomad={hasNomad} hasReadyNomad={hasReadyNomad} hasVault={hasVault} hasReadyVault={hasReadyVault} />}

      {/* KPI cards */}
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4 sm:gap-4">
        {cards.map((card) => (
          <button key={card.kind} type="button" onClick={() => setDetail({ kind: card.kind })} className="group flex min-w-0 flex-col justify-between rounded-2xl border border-[#e3e8f1] bg-white p-3 text-left shadow-[0_2px_10px_rgba(15,23,42,0.03)] transition hover:border-indigo-300 dark:border-slate-800/90 dark:bg-[#0f172a]/95 dark:hover:border-indigo-500/40 sm:p-5">
            <span className="flex items-start justify-between gap-2 text-xs text-slate-500 dark:text-slate-400"><span className="font-medium group-hover:text-indigo-600 dark:group-hover:text-indigo-400">{card.label}</span><span className={`shrink-0 rounded-xl p-1.5 sm:p-2 ${iconTones[card.tone]}`}><card.icon className="h-4 w-4" aria-hidden="true" /></span></span>
            <span className="mt-3 block text-3xl font-semibold tracking-tight text-slate-900 tabular-nums dark:text-slate-100">{card.value}</span>
            <span className="mt-1 block text-xs leading-relaxed text-slate-500 dark:text-slate-400">{card.sub}</span>
          </button>
        ))}
      </div>

      {/* Clusters + Alerts */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <section aria-label={tr('集群状态', 'Cluster status')} className="min-w-0">
          <Card title={<h2>{tr('集群状态', 'Cluster status')}</h2>} bodyClassName="p-0" actions={
            <div className="inline-flex flex-wrap gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-800" role="group" aria-label={tr('集群类型筛选', 'Filter cluster type')}>
              {(['all', 'nomad', 'vault', 'consul'] as const).map((filter) => (
                <button key={filter} type="button" aria-pressed={clusterFilter === filter} onClick={() => setClusterFilter(filter)} className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${clusterFilter === filter ? 'bg-white text-indigo-600 shadow-sm dark:bg-slate-700 dark:text-indigo-300' : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'}`}>
                  {filter === 'all' ? tr('全部', 'All') : filter === 'nomad' ? 'Nomad' : filter === 'consul' ? 'Consul' : 'Vault'}
                </button>
              ))}
            </div>
          }>
            {visibleClusters.length ? <ClusterRows items={visibleClusters} onSelect={selectCluster} /> : (
              <div className="p-5"><EmptyState
                icon={<Boxes className="h-6 w-6" />}
                title={clusterItems.length ? tr('暂无此类型集群', 'No clusters of this type') : tr('尚未创建集群', 'No clusters yet')}
                description={tr('从主机接入开始，部署并纳管 Nomad、Vault 或 Consul 集群。', 'Connect hosts, then deploy and manage Nomad, Vault, or Consul clusters.')}
                action={<Link to={hasHosts ? clusterFilter === 'vault' ? '/vault' : clusterFilter === 'consul' ? '/consul' : '/nomad' : '/infra'} className={secondaryEntryClass}>{hasHosts ? tr('前往创建集群', 'Create a cluster') : tr('先去接入主机', 'Connect hosts first')}<ArrowRight className="h-3 w-3" /></Link>}
              /></div>
            )}
          </Card>
        </section>
        <section aria-label={tr('健康与待办', 'Health & attention')} className="min-w-0">
          <Card title={<h2>{tr('健康与待办', 'Health & attention')}</h2>} bodyClassName="p-0" actions={<span className="text-xs text-slate-500 dark:text-slate-400">{tr('按优先级排列', 'Sorted by priority')}</span>}>
            {attention.length ? (
              <>
                <AttentionList items={attention.slice(0, 4)} onSelect={selectAlert} />
                <div className="border-t border-slate-100 px-5 py-3 dark:border-slate-800"><button type="button" className={secondaryEntryClass} onClick={() => setDetail({ kind: 'attention' })}>{tr(`查看全部 ${attention.length} 项`, `View all ${attention.length} item(s)`)}<ArrowRight className="h-3 w-3" /></button></div>
              </>
            ) : <div className="p-5"><EmptyState icon={<ShieldCheck className="h-6 w-6" />} title={tr('暂无待办', 'No attention items')} description={tr('当前没有需要处理的巡检异常或待办建议。', 'No health alerts or recommendations require attention.')} /></div>}
          </Card>
        </section>
      </div>

      {/* Recent Operations + Audit */}
      <section aria-label={tr('最近动态', 'Recent activity')}>
        <Card bodyClassName="p-0">
          <div className="flex flex-wrap items-center justify-between gap-x-4 border-b border-slate-100 px-5 dark:border-slate-800">
            <div role="tablist" aria-label={tr('最近动态', 'Recent activity')} className="flex flex-wrap gap-5" onKeyDown={(event) => {
              if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
              const next = event.key === 'Home' ? 'tasks' : event.key === 'End' ? 'audit' : activityTab === 'tasks' ? 'audit' : 'tasks';
              event.preventDefault();
              setActivityTab(next);
              document.getElementById(`dashboard-${next}-tab`)?.focus();
            }}>
              {(['tasks', 'audit'] as const).map((tab) => (
                <button key={tab} id={`dashboard-${tab}-tab`} type="button" role="tab" aria-selected={activityTab === tab} aria-controls={`dashboard-${tab}-panel`} tabIndex={activityTab === tab ? 0 : -1} onClick={() => setActivityTab(tab)} className={`border-b-2 py-3.5 text-sm font-medium transition ${activityTab === tab ? 'border-indigo-500 text-indigo-600 dark:text-indigo-300' : 'border-transparent text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'}`}>
                  {tab === 'tasks' ? tr('运维任务', 'Operations') : tr('审计动态', 'Audit events')}
                </button>
              ))}
            </div>
            {activityTab === 'tasks' ? <button type="button" onClick={viewTaskList} className={`${secondaryEntryClass} py-2`}>{tr('全部任务', 'All operations')}<ArrowUpRight className="h-3 w-3" /></button> : <Link to="/audit" className={`${secondaryEntryClass} py-2`}>{tr('全部日志', 'All audit logs')}<ArrowUpRight className="h-3 w-3" /></Link>}
          </div>
          <div id="dashboard-tasks-panel" role="tabpanel" aria-labelledby="dashboard-tasks-tab" hidden={activityTab !== 'tasks'}>
            {recentOps.length ? <div className="divide-y divide-slate-100 dark:divide-slate-800">{recentOps.map((task) => (
              <div key={task.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
                <div className="min-w-0 flex-1">
                  <button type="button" onClick={() => viewTask(task.id, formatActionLabel(task.action, locale))} className="text-left text-sm font-medium text-indigo-600 hover:underline dark:text-indigo-400">{formatActionLabel(task.action, locale)}</button>
                  <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">{task.triggered_by || '-'} · {fmtTime(task.created_at, locale)}</div>
                </div>
                <StatusBadge value={task.status} />
              </div>
            ))}</div> : <div className="p-5"><EmptyState icon={<Clock className="h-6 w-6" />} title={tr('暂无运维任务', 'No recent operations')} description={tr('集群部署、升级与自更新任务将在此展示。', 'Cluster deployments, upgrades, and self-updates will appear here.')} /></div>}
          </div>
          <div id="dashboard-audit-panel" role="tabpanel" aria-labelledby="dashboard-audit-tab" hidden={activityTab !== 'audit'}>
            {recentAudit.length ? <div className="divide-y divide-slate-100 dark:divide-slate-800">{recentAudit.map((log) => (
              <div key={log.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
                <div className="min-w-0 flex-1">
                  <div className="break-words text-sm font-medium text-slate-900 dark:text-slate-100">{formatActionLabel(log.action, locale)}<span className="mx-1.5 text-slate-400">·</span><span className="font-normal text-slate-500 dark:text-slate-400">{log.resource_name || formatResourceLabel(log.resource_type, locale)}</span></div>
                  <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">{log.actor_name || '-'} · {fmtTime(log.created_at, locale)}</div>
                </div>
                <StatusBadge value={log.result} />
              </div>
            ))}</div> : <div className="p-5"><EmptyState title={tr('暂无审计日志', 'No audit events')} description={tr('控制面操作与登录记录将自动写入审计日志。', 'Control plane actions and sign-ins are recorded automatically.')} /></div>}
          </div>
        </Card>
      </section>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-slate-500 dark:text-slate-400" role="status">
        <span className="inline-flex items-center gap-2"><span className={`h-1.5 w-1.5 rounded-full ${err ? 'bg-amber-500' : 'bg-emerald-500'}`} aria-hidden="true" />{loading ? tr('正在刷新…', 'Refreshing…') : tr('上次成功更新：', 'Last successful update: ')}{!loading && fmtTime(updatedAt, locale)}</span>
        {data.cron_summary && <Link to="/cron" className="hover:text-indigo-600 dark:hover:text-indigo-300">{tr(`定时巡检 ${data.cron_summary.enabled}/${data.cron_summary.total} 启用`, `Scheduled checks ${data.cron_summary.enabled}/${data.cron_summary.total} enabled`)}</Link>}
        {data.backup_alerts?.last_run && <Link to="/cron" className="inline-flex items-center gap-1.5 hover:text-indigo-600 dark:hover:text-indigo-300">{tr('最近灾备', 'Latest backup')}<StatusBadge value={data.backup_alerts.last_run.status} /></Link>}
      </div>

      {detail && (
        <Drawer
          title={detailTitle}
          subtitle={tr('查看当前总览快照与相关处理入口', 'Current dashboard snapshot and related actions')}
          onClose={() => setDetail(null)}
          width="md"
          footer={
            detail.kind === 'hosts' ? <Link to="/infra" onClick={() => setDetail(null)} className={entryClass}>{tr('前往基础设施', 'Open infrastructure')}<ArrowUpRight className="h-3.5 w-3.5" /></Link>
              : detail.kind === 'clusters' ? <><Link to="/nomad" onClick={() => setDetail(null)} className={entryClass}>Nomad<ArrowUpRight className="h-3.5 w-3.5" /></Link><Link to="/vault" onClick={() => setDetail(null)} className={entryClass}>Vault<ArrowUpRight className="h-3.5 w-3.5" /></Link></>
                : detail.kind === 'reconcile' ? <Button size="sm" onClick={viewTaskList}>{tr('全部运维任务', 'All operations')}<ArrowRight className="h-3.5 w-3.5" /></Button>
                  : selectedCluster ? <Link to={dashboardClusterPath(selectedCluster)} onClick={() => setDetail(null)} className={entryClass}>{tr('进入集群管理', 'Manage cluster')}<ArrowUpRight className="h-3.5 w-3.5" /></Link>
                    : selectedAlert ? selectedAlert.href ? <Link to={selectedAlert.href} onClick={() => setDetail(null)} className={entryClass}>{selectedAlert.actionLabel}<ArrowUpRight className="h-3.5 w-3.5" /></Link> : <Button size="sm" variant="primary" onClick={() => selectedAlert.taskId ? viewTask(selectedAlert.taskId) : viewTaskList()}>{selectedAlert.actionLabel}<ArrowRight className="h-3.5 w-3.5" /></Button>
                      : undefined
          }
        >
          {detail.kind === 'hosts' && (
            <div className="space-y-5">
              <p className="text-sm leading-relaxed text-slate-500 dark:text-slate-400">{tr('先核对主机在线状态，再进入基础设施查看连接信息与最近探测结果。', 'Review host availability, then inspect connection information and recent probes under Infrastructure.')}</p>
              <DetailRows items={[
                [tr('托管总数', 'Managed total'), nodes.total ?? 0],
                [tr('在线', 'Online'), nodes.online ?? 0],
                [tr('离线', 'Offline'), nodes.offline ?? 0],
                [tr('待探测或其他状态', 'Pending probe or other states'), Math.max(0, (nodes.total ?? 0) - (nodes.online ?? 0) - (nodes.offline ?? 0))],
              ]} />
              <AttentionList items={attention.filter((item) => item.kind === 'host' || item.kind === 'clock')} onSelect={selectAlert} />
            </div>
          )}
          {detail.kind === 'clusters' && (clusterItems.length
            ? <ClusterRows items={clusterItems} onSelect={selectCluster} onNavigate={() => setDetail(null)} />
            : <EmptyState title={tr('尚未创建集群', 'No clusters yet')} description={tr('部署集群后即可在此查看状态与管理入口。', 'Deploy a cluster to view its state and management entry here.')} />)}
          {detail.kind === 'certificates' && (certificateAttention.length
            ? <AttentionList items={certificateAttention} onSelect={selectAlert} />
            : <EmptyState icon={<ShieldCheck className="h-6 w-6" />} title={tr('当前无临期证书', 'No expiring certificates')} description={tr('集群证书将在进入预警期限后展示。', 'Cluster certificates appear when they enter the expiry warning window.')} />)}
          {detail.kind === 'attention' && (attention.length
            ? <AttentionList items={attention} onSelect={selectAlert} />
            : <EmptyState title={tr('暂无待办', 'No attention items')} description={tr('当前没有需要处理的巡检异常或待办建议。', 'No health alerts or recommendations require attention.')} />)}
          {detail.kind === 'reconcile' && (reconcileTasks.length ? (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {reconcileTasks.map((task) => (
                <button key={task.id} type="button" onClick={() => viewTask(task.id, formatActionLabel(task.action, locale))} className="flex w-full items-start justify-between gap-3 py-4 text-left">
                  <span className="min-w-0">
                    <span className="block text-sm font-medium text-indigo-600 dark:text-indigo-400">{formatActionLabel(task.action, locale)}</span>
                    <span className="mt-1 block text-xs text-slate-500 dark:text-slate-400">{task.triggered_by || '-'} · {fmtTime(task.created_at, locale)}</span>
                    {task.error_message && <span className="mt-2 block break-words text-xs text-slate-500 dark:text-slate-400">{task.error_message}</span>}
                  </span>
                  <StatusBadge value={task.status} />
                </button>
              ))}
            </div>
          ) : <EmptyState title={tr('当前无待核对任务', 'No tasks need reconciliation')} description={tr('需人工确认远端状态的任务将在此展示。', 'Tasks that need manual verification of the remote state appear here.')} />)}
          {detail.kind === 'cluster' && (selectedCluster ? (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone="blue">{selectedCluster.type === 'vault' ? 'Vault' : selectedCluster.type === 'consul' ? 'Consul' : 'Nomad'}</Badge>
                <StatusBadge value={dashboardClusterStatus(selectedCluster)} />
                {selectedCluster.maintenance_mode && <Badge tone="amber">{tr('维护中', 'Maintenance')}</Badge>}
              </div>
              <DetailRows items={[
                [tr('部署模式', 'Deployment mode'), selectedCluster.mode === 'single' ? tr('单机', 'Single') : tr('高可用', 'HA')],
                [tr('初始化状态', 'Initialization'), <StatusBadge value={selectedCluster.init_state} />],
                [tr('维护模式', 'Maintenance mode'), selectedCluster.maintenance_mode ? selectedCluster.maintenance_reason || tr('已开启', 'Enabled') : tr('未开启', 'Disabled')],
              ]} />
              <div>
                <h3 className="mb-2 text-sm font-semibold text-slate-900 dark:text-slate-100">{tr('关联待办', 'Related attention items')}</h3>
                {clusterAttention.length ? <AttentionList items={clusterAttention} onSelect={selectAlert} /> : <p className="text-xs text-slate-500 dark:text-slate-400">{tr('当前没有关联待办。', 'No related attention items.')}</p>}
              </div>
              {selectedCluster.type === 'nomad' && selectedCluster.init_state === 'initialized' && <Link to={`/jobs?cluster_id=${encodeURIComponent(selectedCluster.id)}`} onClick={() => setDetail(null)} className={secondaryEntryClass}>{tr('打开此集群的 Job 中心', 'Open Job Center for this cluster')}<ArrowUpRight className="h-3 w-3" /></Link>}
            </div>
          ) : <EmptyState title={tr('集群已不在当前总览中', 'Cluster is no longer in this snapshot')} description={tr('关闭侧栏或刷新总览以查看最新状态。', 'Close this drawer or refresh the dashboard for the latest state.')} />)}
          {detail.kind === 'alert' && (
            <div className="space-y-5">
              <button type="button" className={secondaryEntryClass} onClick={() => setDetail({ kind: 'attention' })}><ArrowLeft className="h-3.5 w-3.5" />{tr('全部待办', 'All attention items')}</button>
              {selectedAlert ? (
                <>
                  <div><AttentionBadge severity={selectedAlert.severity} /><p className="mt-3 break-words text-sm leading-relaxed text-slate-700 dark:text-slate-200">{selectedAlert.description}</p></div>
                  <div className="rounded-xl bg-slate-50 p-4 dark:bg-slate-800/60"><h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">{tr('下一步', 'Next step')}</h3><p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">{selectedAlert.nextStep}</p></div>
                  {selectedAlert.clusterId && clusterItems.find((cluster) => cluster.id === selectedAlert.clusterId) && <button type="button" onClick={() => setDetail({ kind: 'cluster', id: selectedAlert.clusterId! })} className={secondaryEntryClass}>{tr('查看关联集群', 'View related cluster')}<ArrowRight className="h-3 w-3" /></button>}
                </>
              ) : <EmptyState title={tr('此项已不在当前待办中', 'This item is no longer pending')} description={tr('最近一次刷新后，此项预警已消失或状态已变化。', 'The alert cleared or changed after the latest refresh.')} />}
            </div>
          )}
          <p className="mt-6 border-t border-slate-100 pt-3 text-xs text-slate-400 dark:border-slate-800">{tr('上次成功更新：', 'Last successful update: ')}{fmtTime(updatedAt, locale)}</p>
        </Drawer>
      )}
    </div>
  );
}
