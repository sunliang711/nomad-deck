// Release cache listing helpers: grouping and plain-language keep reasons.

export interface KeepReason {
  type: string;
  name?: string;
}

export interface CacheEntry {
  id: string;
  kind: 'hashicorp' | 'cni' | 'docker' | string;
  product: string;
  version: string;
  upstream: string;
  platform: string;
  size_bytes: number;
  cached_at: string;
  last_used_at: string;
  complete: boolean;
  keep: KeepReason[];
  stale: boolean;
}

export interface CacheReport {
  entries: CacheEntry[];
  total_bytes: number;
  stale_bytes: number;
  stale_count: number;
  retention_days: number;
  cutoff: string;
  disk_free_bytes: number;
  disk_total_bytes: number;
}

export interface CacheGroup {
  key: string;
  title: string;
  totalBytes: number;
  entries: CacheEntry[];
}

type Tr = (zh: string, en: string) => string;

const PRODUCT_TITLES: Record<string, string> = { nomad: 'Nomad', vault: 'Vault', consul: 'Consul' };

function groupOf(e: CacheEntry, tr: Tr): { key: string; title: string; order: number } {
  if (e.kind === 'hashicorp') {
    const order = e.product === 'nomad' ? 0 : e.product === 'vault' ? 1 : 2;
    return { key: `hashicorp/${e.product}`, title: PRODUCT_TITLES[e.product] || e.product, order };
  }
  if (e.kind === 'cni') return { key: 'cni', title: tr('CNI 插件', 'CNI Plugins'), order: 3 };
  return { key: `docker/${e.platform}`, title: `Docker · ${e.platform}`, order: 4 };
}

function versionParts(v: string): number[] {
  return v
    .replace(/^v/, '')
    .split(/[^0-9]+/)
    .filter(Boolean)
    .map((n) => Number(n));
}

/** Compares MAJOR.MINOR.PATCH-like versions numerically. */
export function compareVersions(a: string, b: string): number {
  const pa = versionParts(a);
  const pb = versionParts(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** Groups entries by product (Docker by target), newest version first. */
export function groupCacheEntries(entries: CacheEntry[], tr: Tr): CacheGroup[] {
  const groups = new Map<string, CacheGroup & { order: number }>();
  for (const e of entries) {
    const g = groupOf(e, tr);
    let cur = groups.get(g.key);
    if (!cur) {
      cur = { key: g.key, title: g.title, order: g.order, totalBytes: 0, entries: [] };
      groups.set(g.key, cur);
    }
    cur.entries.push(e);
    cur.totalBytes += e.size_bytes || 0;
  }
  const out = [...groups.values()].sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
  for (const g of out) {
    g.entries.sort(
      (a, b) =>
        a.product.localeCompare(b.product) || compareVersions(b.upstream || b.version, a.upstream || a.version) || a.platform.localeCompare(b.platform),
    );
  }
  return out.map(({ order: _order, ...g }) => g);
}

export function keepReasonText(r: KeepReason, tr: Tr): string {
  const name = r.name || '';
  switch (r.type) {
    case 'cluster_current':
      return tr(`集群 ${name} 正在使用`, `In use by cluster ${name}`);
    case 'cluster_kept':
      return tr(`集群 ${name} 回退保留`, `Kept for rollback by ${name}`);
    case 'cluster_cni':
      return tr(`集群 ${name} 的 CNI 版本`, `CNI version of ${name}`);
    case 'host_docker':
      return tr(`主机 ${name} 已安装`, `Installed on host ${name}`);
    case 'docker_bundle':
      return tr('在用 Docker 版本的配套包', 'Companion of an in-use Docker version');
    case 'default_version':
      return tr('系统设置的默认版本', 'Default version in settings');
    case 'recent':
      return tr('24 小时内使用过', 'Used in the last 24 hours');
    default:
      return r.type;
  }
}

/** The date after which an unused entry becomes eligible for cleanup. */
export function cleanupEligibleAt(e: CacheEntry, retentionDays: number): Date | null {
  const used = new Date(e.last_used_at);
  if (Number.isNaN(used.getTime())) return null;
  return new Date(used.getTime() + retentionDays * 86400_000);
}
