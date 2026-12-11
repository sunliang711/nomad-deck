import { trText, type Locale } from './locale.ts';

export interface DashboardCluster {
  id: string;
  name: string;
  type: string;
  mode: string;
  init_state: string;
  health_status: string;
  maintenance_mode?: boolean;
  maintenance_reason?: string;
}

export interface DashboardTask {
  id: string;
  action: string;
  status: string;
  target_type?: string;
  target_id?: string;
  triggered_by: string;
  created_at?: string | null;
  error_message?: string;
}

export interface DashboardJobAlert {
  cluster_id: string;
  cluster_name: string;
  namespace: string;
  job_id: string;
  job_type: string;
  status: string;
  severity: 'critical' | 'warning' | string;
  summary: string;
  reasons?: string[];
  since?: string;
}

export interface DashboardSummary {
  control_plane?: {
    version?: string;
    latest_version?: string;
    update_available?: boolean;
    activated?: boolean;
    maintenance_barrier?: string;
    key_rotation_state?: string;
  };
  nodes?: {
    total?: number;
    online?: number;
    offline?: number;
    offline_nodes?: Array<{ id: string; name: string; host: string; last_error?: string; last_checked_at?: string | null }> | null;
    clock_skew_alerts?: Array<{ node_id: string; node_name: string; host: string; time_sync: string; clock_skew_ms: number }> | null;
  };
  clusters?: { total?: number; nomad?: number; vault?: number; items?: DashboardCluster[] | null };
  vault_alerts?: Array<{ cluster_id: string; cluster_name: string; kind: string; message: string }> | null;
  cert_alerts?: Array<{ cluster_id: string; cluster_name: string; kind: string; node?: string; expires_at?: string; days_left: number }> | null;
  job_alerts?: DashboardJobAlert[] | null;
  backup_alerts?: {
    enabled: boolean;
    total_targets: number;
    offsite_targets: number;
    missing_offsite_target: boolean;
    consecutive_failures: number;
    last_run?: { id: string; status: string; started_at?: string; finished_at?: string | null } | null;
  } | null;
  pending_reconcile_tasks?: DashboardTask[] | null;
  recent_operations?: DashboardTask[] | null;
  recent_audit_logs?: Array<{
    id: string;
    action: string;
    resource_type: string;
    resource_name?: string;
    actor_name?: string;
    result: string;
    created_at?: string | null;
  }> | null;
  cron_summary?: { total: number; enabled: number; failed: number };
}

export type AttentionKind = 'control' | 'backup' | 'vault' | 'host' | 'clock' | 'certificate' | 'reconcile' | 'cron' | 'update' | 'cluster' | 'job';
export interface DashboardAttention {
  id: string;
  kind: AttentionKind;
  severity: 'critical' | 'warning' | 'info';
  title: string;
  description: string;
  nextStep: string;
  actionLabel: string;
  href?: string;
  taskId?: string;
  clusterId?: string;
}

/** 总览、详情侧栏及证书待办共用同一集群入口，避免丢失集群或运维标签。 */
export function dashboardClusterPath(cluster: Pick<DashboardCluster, 'id' | 'type'>, ops = false): string {
  const base = cluster.type === 'nomad' ? '/nomad' : cluster.type === 'consul' ? '/consul' : '/vault';
  return `${base}?id=${encodeURIComponent(cluster.id)}${ops ? '&tab=ops' : ''}`;
}

/** 未部署集群显示待部署，不将初次无法连接误报为运行故障。 */
export function dashboardClusterStatus(cluster: DashboardCluster): string {
  return cluster.init_state === 'uninitialized' && cluster.health_status === 'unreachable'
    ? 'uninitialized'
    : cluster.health_status;
}

/** 将已有巡检结果整理成统一队列；原始告警仍是详情与处理入口的依据。 */
export function dashboardAttention(data: DashboardSummary, locale: Locale, now = Date.now()): DashboardAttention[] {
  const tr = (zh: string, en: string) => trText(zh, en, locale);
  const items: DashboardAttention[] = [];
  const cp = data.control_plane;
  const clusters = data.clusters?.items || [];
  const backup = data.backup_alerts;
  if (cp?.activated === false) items.push({
    id: 'control:activation', kind: 'control', severity: 'warning',
    title: tr('控制面尚未激活', 'Control plane is not activated'),
    description: tr('自动调度与解封已暂停，以防迁移后双活冲突。', 'Auto-scheduling and unseal are paused to prevent split-brain after migration.'),
    nextStep: tr('确认原控制面已停用，再前往环境迁移页激活。', 'Confirm the previous control plane is stopped, then activate under Migration.'),
    actionLabel: tr('前往激活', 'Activate control plane'), href: '/migration-backup',
  });
  if (cp?.maintenance_barrier) items.push({
    id: 'control:barrier', kind: 'control', severity: 'warning',
    title: tr('全局维护屏障生效中', 'Global maintenance barrier is active'), description: cp.maintenance_barrier,
    nextStep: tr('查看运维任务，核对维护操作的执行状态。', 'Review operation tasks and check the maintenance progress.'),
    actionLabel: tr('查看运维任务', 'View operations'),
  });
  if (backup && backup.consecutive_failures > 0) items.push({
    id: 'backup:failed', kind: 'backup', severity: 'critical',
    title: tr(`灾备备份连续失败 ${backup.consecutive_failures} 次`, `Backup failed ${backup.consecutive_failures} consecutive time(s)`),
    description: tr('控制面灾备需要检查。', 'Control plane backup requires attention.'),
    nextStep: tr('检查灾备目标与执行记录，确认下一次备份成功。', 'Check backup targets and run history, then verify a successful backup.'),
    actionLabel: tr('查看灾备配置', 'View backup configuration'), href: '/cron',
  });
  for (const [index, alert] of (data.vault_alerts || []).entries()) {
    const critical = alert.kind === 'health' && ['sealed', 'unreachable', 'failed'].includes(clusters.find(c => c.id === alert.cluster_id)?.health_status || '');
    items.push({
      id: `vault:${alert.cluster_id}:${alert.kind}:${index}`, kind: 'vault', severity: critical ? 'critical' : 'warning',
      title: `${alert.cluster_name} · ${tr('Vault 预警', 'Vault alert')}`, description: alert.message, clusterId: alert.cluster_id,
      nextStep: tr('检查集群健康状态与自动解封抑制原因，再按运维流程处理。', 'Check cluster health and auto-unseal suppression before proceeding with operations.'),
      actionLabel: tr('查看 Vault 运维', 'View Vault operations'), href: dashboardClusterPath({ id: alert.cluster_id, type: 'vault' }, true),
    });
  }
  for (const cluster of clusters) {
    if (cluster.init_state !== 'initialized' || !['sealed', 'unreachable', 'degraded', 'failed'].includes(cluster.health_status)) continue;
    // Vault 健康事件已由巡检提供时，只保留一条，避免重复计数。
    if ((data.vault_alerts || []).some(alert => alert.cluster_id === cluster.id && alert.kind === 'health')) continue;
    items.push({
      id: `cluster:${cluster.id}`, kind: 'cluster', severity: cluster.health_status === 'degraded' ? 'warning' : 'critical', clusterId: cluster.id,
      title: tr(`${cluster.name} 集群状态异常`, `${cluster.name} cluster health alert`),
      description: tr('集群健康检查未通过，请核对节点与服务状态。', 'Cluster health checks are failing. Review nodes and services.'),
      nextStep: tr('进入集群管理，检查健康状态、节点和最近运维记录。', 'Open cluster management to inspect health, nodes, and recent operations.'),
      actionLabel: tr('进入集群管理', 'Manage cluster'), href: dashboardClusterPath(cluster),
    });
  }
  for (const job of data.job_alerts || []) {
    const ns = job.namespace || 'default';
    const jobLabel = ns === 'default' ? job.job_id : `${ns}/${job.job_id}`;
    const desc = (job.reasons && job.reasons.length > 0 ? job.reasons.join('；') : job.summary) || tr('Job 运行状态异常，请进入 Job 中心排查。', 'Job health check failed. Inspect runtime state in Job Center.');
    items.push({
      id: `job:${job.cluster_id}:${ns}:${job.job_id}`,
      kind: 'job',
      severity: job.severity === 'critical' ? 'critical' : 'warning',
      clusterId: job.cluster_id,
      title: tr(`${job.cluster_name} · Job ${jobLabel} 异常`, `${job.cluster_name} · Job ${jobLabel} unhealthy`),
      description: desc,
      nextStep: tr('进入 Job 中心查看副本状态、事件日志与服务健康检查。', 'Open Job Center to inspect allocations, task events, and service health checks.'),
      actionLabel: tr('查看 Job 运行态', 'Inspect Job Runtime'),
      href: `/jobs?cluster_id=${encodeURIComponent(job.cluster_id)}&namespace=${encodeURIComponent(ns)}&job=${encodeURIComponent(job.job_id)}&tab=runtime`,
    });
  }
  if ((data.nodes?.offline_nodes || []).length > 0) {
    for (const node of data.nodes!.offline_nodes!) {
      items.push({
        id: `host:offline:${node.id}`,
        kind: 'host',
        severity: 'critical',
        title: tr(`主机 ${node.name}（${node.host}）离线`, `Host ${node.name} (${node.host}) offline`),
        description: node.last_error || tr('控制面无法确认该主机的当前运行状态。', 'The control plane cannot confirm the current state of this host.'),
        nextStep: tr('检查主机网络连接、SSH 可达性与最近探测结果。', 'Check host network reachability, SSH connectivity, and recent probe results.'),
        actionLabel: tr('查看主机详情', 'Inspect Host'),
        href: `/infra/hosts/${encodeURIComponent(node.id)}`,
      });
    }
  } else if ((data.nodes?.offline || 0) > 0) {
    items.push({
      id: 'hosts:offline', kind: 'host', severity: 'critical',
      title: tr(`${data.nodes!.offline} 台托管主机离线`, `${data.nodes!.offline} managed host(s) offline`),
      description: tr('控制面无法确认离线主机的当前运行状态。', 'The control plane cannot confirm the current state of offline hosts.'),
      nextStep: tr('前往基础设施定位离线主机，检查连接信息与最近探测结果。', 'Locate offline hosts under Infrastructure and check connections and recent probes.'),
      actionLabel: tr('查看托管主机', 'View managed hosts'), href: '/infra',
    });
  }
  for (const alert of data.nodes?.clock_skew_alerts || []) items.push({
    id: `clock:${alert.node_id}`, kind: 'clock', severity: 'warning',
    title: tr(`${alert.node_name} 时钟同步异常`, `${alert.node_name} clock sync alert`),
    description: `${alert.host} · ${alert.time_sync || tr('状态未知', 'Unknown')} · ${alert.clock_skew_ms} ms`,
    nextStep: tr('检查主机时间同步服务，重新探测并确认时钟偏差。', 'Check the host time synchronization service, then probe and verify clock skew.'),
    actionLabel: tr('查看托管主机', 'View managed hosts'), href: '/infra',
  });
  for (const [index, cert] of (data.cert_alerts || []).entries()) {
    const cluster = clusters.find(c => c.id === cert.cluster_id);
    const expiresAt = cert.expires_at ? Date.parse(cert.expires_at) : NaN;
    // days_left 按天取整，0 天可能仍然有效，优先用准确到期时间判断。
    const expired = Number.isFinite(expiresAt) ? expiresAt <= now : cert.days_left < 0;
    items.push({
      id: `certificate:${cert.cluster_id}:${cert.kind}:${cert.node || ''}:${cert.expires_at || index}`,
      kind: 'certificate', severity: expired ? 'critical' : 'warning', clusterId: cert.cluster_id,
      title: tr(`${cert.cluster_name} 证书${expired ? '已过期' : '临期'}`, `${cert.cluster_name} certificate ${expired ? 'expired' : 'expiring'}`),
      description: `${cert.kind}${cert.node ? ` / ${cert.node}` : ''} · ${expired ? tr('已超过有效期', 'Expired') : tr(`剩余 ${cert.days_left} 天`, `${cert.days_left} day(s) remaining`)}`,
      nextStep: tr('进入集群运维核对证书，执行续期或轮换后复查集群健康。', 'Review certificates under cluster operations, renew or rotate them, then verify cluster health.'),
      actionLabel: tr('查看集群证书', 'View cluster certificates'),
      href: cluster ? dashboardClusterPath(cluster, true) : '/nomad',
    });
  }
  for (const task of data.pending_reconcile_tasks || []) items.push({
    id: `task:${task.id}`, kind: 'reconcile', severity: 'warning', taskId: task.id,
    clusterId: task.target_type === 'cluster' || task.target_type === 'nomad_cluster' || task.target_type === 'vault_cluster' ? task.target_id : undefined,
    title: tr('运维任务结果待核对', 'Operation result needs reconciliation'),
    description: task.error_message || tr('需人工确认远端实际状态。', 'The actual remote state needs manual verification.'),
    nextStep: tr('打开任务记录，核对执行日志与远端状态后再确认结果。', 'Open task history and verify logs and the remote state before reconciling the result.'),
    actionLabel: tr('查看任务记录', 'View task history'),
  });
  if ((data.cron_summary?.failed || 0) > 0) items.push({
    id: 'cron:failed', kind: 'cron', severity: 'warning',
    title: tr(`${data.cron_summary!.failed} 项定时任务上次执行失败`, `${data.cron_summary!.failed} scheduled task(s) failed last run`),
    description: tr('查看失败任务的执行记录。', 'Review failed scheduled task runs.'),
    nextStep: tr('进入定时任务，检查错误原因与下次执行计划。', 'Open scheduled tasks and inspect errors and the next scheduled run.'),
    actionLabel: tr('查看定时任务', 'View scheduled tasks'), href: '/cron',
  });
  if (backup?.missing_offsite_target && (data.clusters?.total || 0) > 0) items.push({
    id: 'backup:offsite', kind: 'backup', severity: 'info',
    title: tr('尚未配置 SafeKeep 异地灾备目标', 'SafeKeep offsite target is not configured'),
    description: tr('生产环境建议配置异地灾备。', 'Offsite backup is recommended for production.'),
    nextStep: tr('在定时任务中配置 SafeKeep 异地灾备目标。', 'Configure a SafeKeep offsite backup target under scheduled tasks.'),
    actionLabel: tr('配置异地灾备', 'Configure offsite backup'), href: '/cron',
  });
  if (cp?.update_available) items.push({
    id: 'control:update', kind: 'update', severity: 'info',
    title: tr(`发现新版本 ${cp.latest_version || ''}`, `New release ${cp.latest_version || ''} is available`),
    description: tr('可查看版本说明与升级计划。', 'Review release notes and upgrade options.'),
    nextStep: tr('前往版本与升级，查看更新内容与升级条件。', 'Open Version & Upgrade to review changes and upgrade requirements.'),
    actionLabel: tr('查看更新', 'View update'), href: '/version',
  });
  const priority = { critical: 0, warning: 1, info: 2 };
  return items.sort((a, b) => priority[a.severity] - priority[b.severity]);
}
