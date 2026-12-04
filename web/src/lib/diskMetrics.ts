export interface DiskMountMetric {
  device: string;
  fs_type?: string;
  mount_point: string;
  total_bytes: number;
  used_bytes: number;
  avail_bytes: number;
  percent: number;
}

export interface NodeDiskSummary {
  mount: string;
  defaultPath: string;
  totalBytes: number;
  usedBytes: number;
  availBytes: number;
  percent: number | null;
  mounts: DiskMountMetric[];
}

export function normalizeDiskSummary(node: any): NodeDiskSummary {
  const n = node || {};
  const mounts: DiskMountMetric[] = Array.isArray(n.disk_mounts) ? n.disk_mounts : [];
  const pct = typeof n.disk_percent === 'number' && n.disk_percent >= 0 ? n.disk_percent : null;
  return {
    mount: String(n.disk_mount || '/'),
    defaultPath: String(n.disk_default_path || '/'),
    totalBytes: Number(n.disk_total_bytes || 0),
    usedBytes: Number(n.disk_used_bytes || 0),
    availBytes: Number(n.disk_avail_bytes || 0),
    percent: pct,
    mounts,
  };
}

export function formatDiskCompactBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '0';
  const tib = bytes / (1024 * 1024 * 1024 * 1024);
  if (tib >= 1) return `${tib.toFixed(1)}T`;
  const gib = bytes / (1024 * 1024 * 1024);
  if (gib >= 1) return `${gib.toFixed(1)}G`;
  const mib = bytes / (1024 * 1024);
  return `${Math.round(mib)}M`;
}

export function formatDiskMountsTooltip(mounts: DiskMountMetric[], isEn: boolean): string {
  if (!Array.isArray(mounts) || mounts.length === 0) return '';
  return mounts
    .map((m) => {
      const used = formatDiskCompactBytes(m.used_bytes);
      const total = formatDiskCompactBytes(m.total_bytes);
      const avail = formatDiskCompactBytes(m.avail_bytes);
      const pct = typeof m.percent === 'number' ? m.percent.toFixed(1) : '-';
      return isEn
        ? `${m.mount_point}: ${used}/${total} (${pct}%, ${avail} free)`
        : `${m.mount_point}：已用 ${used}/${total}（${pct}%，可用 ${avail}）`;
    })
    .join('\n');
}
