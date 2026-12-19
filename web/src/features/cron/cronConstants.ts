import { fmtTime } from '../../lib/api.ts';
import type { Locale } from '../../lib/locale.ts';

export const defaultSafeKeepTarget = {
  id: '',
  name: '',
  type: 'safekeep',
  enabled: true,
  retention_count: 14,
  snapshot_retention_count: 7,
  safekeep_url: '',
  safekeep_api_key: '',
  safekeep_api_key_set: false,
  safekeep_targets: '',
  safekeep_subpath: 'nomad-deck',
  safekeep_mode: 'sync',
  safekeep_insecure_tls: false,
};

export const PLAN_PRESETS: Record<string, string> = {
  every_minute: '* * * * *',
  every_5_minutes: '*/5 * * * *',
  every_10_minutes: '*/10 * * * *',
  hourly: '0 * * * *',
  daily: '0 0 * * *',
  weekly: '0 0 * * 1',
  monthly: '0 0 1 * *',
};

export const SCHEDULE_OPTIONS = [
  { value: 'every_minute', label: '每分钟 (* * * * *)', labelEn: 'Every minute (* * * * *)' },
  { value: 'every_5_minutes', label: '每五分钟 (*/5 * * * *)', labelEn: 'Every 5 minutes (*/5 * * * *)' },
  { value: 'every_10_minutes', label: '每10分钟 (*/10 * * * *)', labelEn: 'Every 10 minutes (*/10 * * * *)' },
  { value: 'hourly', label: '每小时 (0 * * * *)', labelEn: 'Hourly (0 * * * *)' },
  { value: 'daily', label: '每天 (0点 · 0 0 * * *)', labelEn: 'Daily (00:00 · 0 0 * * *)' },
  { value: 'weekly', label: '每周 (周一0点 · 0 0 * * 1)', labelEn: 'Weekly (Mon 00:00 · 0 0 * * 1)' },
  { value: 'monthly', label: '每月 (1号0点 · 0 0 1 * *)', labelEn: 'Monthly (1st 00:00 · 0 0 1 * *)' },
  { value: 'cron', label: '自定义', labelEn: 'Custom' },
];

export const RETENTION_CHIPS = [
  { label: '1 天', labelEn: '1 day', value: '24h' },
  { label: '7 天', labelEn: '7 days', value: '7d' },
  { label: '30 天', labelEn: '30 days', value: '30d' },
  { label: '90 天', labelEn: '90 days', value: '90d' },
  { label: '180 天', labelEn: '180 days', value: '180d' },
];

export const ABNORMAL_INTERVAL_CHIPS = [
  { label: '不启用', labelEn: 'Off', value: '' },
  { label: '1 分钟', labelEn: '1m', value: '1m' },
  { label: '2 分钟', labelEn: '2m', value: '2m' },
  { label: '3 分钟', labelEn: '3m', value: '3m' },
  { label: '5 分钟', labelEn: '5m', value: '5m' },
  { label: '10 分钟', labelEn: '10m', value: '10m' },
];

const SCHEDULE_INTERVAL_SECONDS: Record<string, number> = {
  every_minute: 60,
  every_5_minutes: 300,
  every_10_minutes: 600,
  hourly: 3600,
  daily: 86400,
  weekly: 7 * 86400,
  monthly: 28 * 86400,
};

/** Parses durations like `1m`, `90s`, `1h`, `1d` into seconds, or null if invalid. */
export function parseDurationSeconds(raw: string): number | null {
  const s = String(raw || '').trim();
  if (!s) return null;
  const dayMatch = /^(\d+)d$/.exec(s);
  if (dayMatch) {
    const days = Number(dayMatch[1]);
    return days > 0 ? days * 86400 : null;
  }
  const tokenRe = /(\d+(?:\.\d+)?)(h|m|s)/g;
  let total = 0;
  let matched = 0;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(s)) !== null) {
    if (m.index !== matched) return null;
    matched += m[0].length;
    const val = Number(m[1]);
    if (!Number.isFinite(val) || val < 0) return null;
    const unit = m[2] === 'h' ? 3600 : m[2] === 'm' ? 60 : 1;
    total += val * unit;
  }
  return matched === s.length && total > 0 ? total : null;
}

/** Infers the normal trigger interval in seconds for preset or simple step cron expressions. */
export function inferNormalCronIntervalSeconds(scheduleType: string, cronExpr: string): number | null {
  if (scheduleType !== 'cron' && SCHEDULE_INTERVAL_SECONDS[scheduleType]) {
    return SCHEDULE_INTERVAL_SECONDS[scheduleType];
  }
  const fields = String(cronExpr || '').trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const [min, hour, dom, month, dow] = fields;
  if (month !== '*') return null;
  if (hour === '*' && dom === '*' && dow === '*') {
    if (min === '*') return 60;
    const minStep = /^\*\/(\d+)$/.exec(min);
    if (minStep && Number(minStep[1]) > 0) return Number(minStep[1]) * 60;
    if (/^\d+$/.test(min)) return 3600;
  }
  if (/^\d+$/.test(min) && dom === '*' && dow === '*') {
    if (hour === '*') return 3600;
    const hourStep = /^\*\/(\d+)$/.exec(hour);
    if (hourStep && Number(hourStep[1]) > 0) return Number(hourStep[1]) * 3600;
    if (/^\d+$/.test(hour)) return 86400;
  }
  return null;
}

/** Validates an optional abnormal_interval draft against the normal schedule interval. */
export function validateAbnormalIntervalDraft(
  raw: string,
  scheduleType: string,
  cronExpr: string,
  tr: (zh: string, en: string) => string,
): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  const sec = parseDurationSeconds(s);
  if (sec === null || sec < 60) {
    return tr('异常巡检间隔需为合法时长且不小于 1m（例如 1m、2m、5m）', 'Abnormal check interval must be at least 1m (e.g. 1m, 2m, 5m)');
  }
  const normalSec = inferNormalCronIntervalSeconds(scheduleType, cronExpr);
  if (normalSec !== null && sec > normalSec) {
    return tr('异常巡检间隔不能大于正常计划间隔', 'Abnormal check interval cannot exceed the normal schedule interval');
  }
  return '';
}

export const COMMON_TIMEZONES = ['Asia/Singapore', 'Asia/Shanghai', 'UTC', 'America/New_York', 'Europe/London'];

export const BUILTIN_DESCRIPTIONS: Record<string, { zh: string; en: string }> = {
  cluster_health_check: {
    zh: '定时探测纳管主机在线状态、时钟偏差以及 Nomad / Vault 集群健康情况。',
    en: 'Periodically probes managed host reachability, clock skew, and Nomad / Vault cluster health.',
  },
  job_health_check: {
    zh: '定时巡检各 Nomad 集群内运行中的 Job 副本、服务健康检查、频繁重启以及周期/批处理任务失败情况。',
    en: 'Periodically checks Nomad job allocations, service health checks, crash-loops, and periodic/batch failures across clusters.',
  },
  host_firewall_sync: {
    zh: '定期解析已启用防火墙主机的白名单域名，检测 IP 变动或远端规则缺失时通过 SSH 自动更新。',
    en: 'Periodically resolves allowlist domains for enabled host firewalls and pushes SSH updates on IP change or host reboot.',
  },
  cert_expiry_check: {
    zh: '巡检集群 mTLS CA 与节点证书剩余有效期，触发仪表盘预警。',
    en: 'Checks remaining validity of cluster mTLS CAs and node certificates and raises dashboard warnings.',
  },
  vault_token_renew: {
    zh: '自动续租 Vault 运维 Token，防止托管运维权限过期。',
    en: 'Automatically renews Vault management tokens to prevent expiration of managed permissions.',
  },
  vault_auto_unseal_watch: {
    zh: '巡检已启用自动解封的 Vault 节点并在重启密封后自动解封。',
    en: 'Watches auto-unseal Vault nodes and unseals them automatically if sealed after a restart.',
  },
  raft_snapshot_backup: {
    zh: '定期采集 Nomad 与 Vault 集群 Raft 状态快照并按策略清理旧快照。',
    en: 'Periodically captures Nomad & Vault Raft snapshots and prunes old snapshots according to retention policy.',
  },
  control_plane_backup: {
    zh: '将控制面数据库与集群快照打包加密，同步至 SafeKeep 灾备目标。',
    en: 'Packages and encrypts the control-plane database and cluster snapshots to SafeKeep DR targets.',
  },
  self_update_check: {
    zh: '检查 GitHub Release 新版本并更新仪表盘新版本提示状态。',
    en: 'Checks GitHub Releases for newer versions and updates the dashboard update notice.',
  },
  system_proxy_check: {
    zh: '定时通过已配置的系统代理探测 HashiCorp、Docker 与 GitHub 目标连通性及出口 IP。',
    en: 'Periodically probes HashiCorp, Docker, and GitHub connectivity and egress IP via the configured system proxy.',
  },
  cleanup_audit_logs: {
    zh: '按保留时长清理过期的审计日志记录。',
    en: 'Prunes expired audit log records based on retention duration.',
  },
  cleanup_operation_logs: {
    zh: '按保留时长清理过期的异步运维任务日志与定时执行历史。',
    en: 'Prunes expired async operation task logs and cron run history based on retention duration.',
  },
  release_cache_cleanup: {
    zh: '删除超过保留时长未使用、且没有集群或主机在用的 Nomad / Vault / CNI / Docker 安装包缓存。',
    en: 'Deletes cached Nomad / Vault / CNI / Docker packages unused past the retention and not in use by any cluster or host.',
  },
};

// Built-in cleanup jobs whose retention can be overridden per job.
export const RETENTION_JOBS = new Set(['cleanup_audit_logs', 'cleanup_operation_logs', 'release_cache_cleanup']);
// Built-in health check jobs that support configurable ongoing alert reminders.
export const HEALTH_REMINDER_JOBS = new Set(['cluster_health_check', 'job_health_check']);
// Built-in jobs that support a faster polling interval while abnormal.
export const ABNORMAL_INTERVAL_JOBS = new Set(['cluster_health_check', 'job_health_check', 'system_proxy_check', 'cert_expiry_check']);

export function parseIgnoreList(raw: string): string[] {
  const parts = String(raw || '')
    .split(/[\n,;，；]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of parts) {
    if (seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

export function formatScheduleTime(value: string, timezone?: string, locale: Locale = 'zh'): string {
  if (!value || value.startsWith('0001-01-01')) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  try {
    return new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : 'zh-CN', {
      timeZone: timezone || 'Asia/Singapore',
      dateStyle: 'medium',
      timeStyle: 'medium',
      hour12: false,
    }).format(d);
  } catch {
    return fmtTime(value, locale);
  }
}

export function formatDurationMs(ms?: number, startedAt?: string, finishedAt?: string): string {
  if (typeof ms === 'number' && ms > 0) {
    if (ms < 1000) return `${ms} ms`;
    if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
    const m = Math.floor(ms / 60_000);
    const s = Math.round((ms % 60_000) / 1000);
    return `${m}m${s}s`;
  }
  if (!startedAt || !finishedAt || finishedAt.startsWith('0001-01-01')) return '';
  const diff = new Date(finishedAt).getTime() - new Date(startedAt).getTime();
  if (!Number.isFinite(diff) || diff < 0) return '';
  return `${diff} ms`;
}

export function resolveScheduleType(rawType?: string, expr?: string): string {
  const t = (rawType || '').trim();
  const c = (expr || '').trim();
  if (t && PLAN_PRESETS[t] && PLAN_PRESETS[t] === c) return t;
  const matched = Object.keys(PLAN_PRESETS).find((k) => PLAN_PRESETS[k] === c);
  return matched && t !== 'cron' ? matched : 'cron';
}
