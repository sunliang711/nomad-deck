import React from 'react';
import { useI18n } from '../../lib/i18n';

type Tone = 'neutral' | 'green' | 'amber' | 'red' | 'blue' | 'purple';

const statusLabelsZh: Record<string, string> = {
  healthy: '健康', online: '在线', running: '运行中', success: '成功', succeeded: '成功', successful: '成功',
  active: '运行中', ok: '正常', completed: '已完成', complete: '已完成', enabled: '已启用', ready: '就绪',
  alive: '存活', leaving: '离开中', left: '已退出', stopped: '已停止', ineligible: '不可调度', draining: '排空中',
  initialized: '已初始化', uninitialized: '待部署', unknown: '待探测', degraded: '状态异常',
  pending: '等待中', waiting: '等待中', upgrading: '升级中', warn: '需关注', sealed: '已密封',
  init_in_doubt: '初始化待核对', needs_reconcile: '需核对', needs_reapply: '需重新应用', partial_success: '部分成功',
  timeout: '已超时', failed: '失败', failure: '失败', offline: '离线', unreachable: '无法连接',
  fail: '异常', rolled_back: '已回退', anomaly: '异常', timed_out: '已超时', cancelled: '已取消', idle: '空闲', disabled: '已停用',
  inactive: '未运行', interrupted: '已中断', sync: '同步', async: '异步', applied: '已应用', draft: '草稿', drifted: '已漂移', skipped: '已跳过',
  dead: '已结束', paused: '已暂停', blocked: '受阻', lost: '失联', evicted: '已驱逐', canceled: '已取消', synced: '已同步',
};

const statusLabelsEn: Record<string, string> = {
  healthy: 'Healthy', online: 'Online', running: 'Running', success: 'Success', succeeded: 'Succeeded', successful: 'Succeeded',
  active: 'Active', ok: 'OK', completed: 'Completed', complete: 'Complete', enabled: 'Enabled', ready: 'Ready',
  alive: 'Alive', leaving: 'Leaving', left: 'Left', stopped: 'Stopped', ineligible: 'Ineligible', draining: 'Draining',
  initialized: 'Initialized', uninitialized: 'Pending Deploy', unknown: 'Pending Probe', degraded: 'Degraded',
  pending: 'Pending', waiting: 'Waiting', upgrading: 'Upgrading', warn: 'Warning', sealed: 'Sealed',
  init_in_doubt: 'Init Uncertain', needs_reconcile: 'Needs Reconcile', needs_reapply: 'Needs Re-apply', partial_success: 'Partial Success',
  timeout: 'Timed Out', failed: 'Failed', failure: 'Failure', offline: 'Offline', unreachable: 'Unreachable',
  fail: 'Error', rolled_back: 'Rolled Back', anomaly: 'Anomaly', timed_out: 'Timed Out', cancelled: 'Cancelled', idle: 'Idle', disabled: 'Disabled',
  inactive: 'Inactive', interrupted: 'Interrupted', sync: 'Sync', async: 'Async', applied: 'Applied', draft: 'Draft', drifted: 'Drifted', skipped: 'Skipped',
  dead: 'Finished', paused: 'Paused', blocked: 'Blocked', lost: 'Lost', evicted: 'Evicted', canceled: 'Cancelled', synced: 'Synced',
};

const toneMap: Record<Tone, string> = {
  neutral: 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
  green: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30',
  amber: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30',
  red: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30',
  blue: 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-500/15 dark:text-indigo-300 dark:border-indigo-500/30',
  purple: 'bg-purple-50 text-purple-700 border-purple-200 dark:bg-purple-500/15 dark:text-purple-300 dark:border-purple-500/30',
};

export function Badge({ tone = 'neutral', children }: { tone?: Tone; children: React.ReactNode }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium ${toneMap[tone]}`}
    >
      {children}
    </span>
  );
}

// statusLabelOf 返回状态值的本地化文字（未知状态原样返回）。
export function statusLabelOf(value: string, locale: string): string {
  const labels = locale === 'en' ? statusLabelsEn : statusLabelsZh;
  return labels[(value || '').toLowerCase()] || value;
}

export function StatusBadge({ value, label }: { value?: string; label?: string }) {
  const { isEn, tr } = useI18n();
  const v = (value || '').toLowerCase();
  const tone = statusTone(v);
  const animated = v === 'running' || v === 'upgrading' || v === 'waiting';
  const labels = isEn ? statusLabelsEn : statusLabelsZh;
  return (
    <span
      className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium ${toneMap[tone]}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full bg-current ${animated ? 'animate-pulse' : ''}`} aria-hidden="true" />
      <span title={value}>{label || labels[v] || value || tr('待探测', 'Pending Probe')}</span>
    </span>
  );
}

export function statusTone(status?: string): Tone {
  switch ((status || '').toLowerCase()) {
    case 'healthy':
    case 'online':
    case 'running':
    case 'success':
    case 'succeeded':
    case 'successful':
    case 'active':
    case 'ok':
    case 'completed':
    case 'complete':
    case 'enabled':
    case 'ready':
    case 'alive':
    case 'initialized':
    case 'applied':
      return 'green';
    case 'degraded':
    case 'pending':
    case 'waiting':
    case 'upgrading':
    case 'warn':
    case 'sealed':
    case 'draining':
    case 'leaving':
    case 'ineligible':
    case 'init_in_doubt':
    case 'needs_reconcile':
    case 'needs_reapply':
    case 'partial_success':
    case 'timeout':
    case 'drifted':
      return 'amber';
    case 'failed':
    case 'failure':
    case 'offline':
    case 'unreachable':
    case 'fail':
    case 'rolled_back':
    case 'anomaly':
    case 'timed_out':
    case 'disabled':
    case 'inactive':
    case 'interrupted':
      return 'red';
    case 'sync':
    case 'async':
      return 'blue';
    default:
      return 'neutral';
  }
}
