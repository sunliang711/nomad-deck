// 集群 Client 默认配置与节点覆盖的前端辅助函数。
// 覆盖项按“组”管理：未覆盖的组显示并使用集群默认值；Meta、Host Volume、Host Network
// 为“合并”语义：集群条目对所有节点生效，节点可追加条目或用同名条目覆盖。

export type OverrideGroup = 'cni' | 'raw_exec' | 'docker' | 'driver_denylist' | 'node_pool' | 'cpu_total_compute';

export const OVERRIDE_GROUPS: OverrideGroup[] = ['cni', 'raw_exec', 'docker', 'driver_denylist', 'node_pool', 'cpu_total_compute'];

// 每个覆盖组对应的草稿字段。
export const GROUP_DRAFT_KEYS: Record<OverrideGroup, string[]> = {
  cni: ['cni'],
  raw_exec: ['raw_exec'],
  docker: ['docker'],
  driver_denylist: ['driver_denylist', 'extra_denylist'],
  node_pool: ['node_pool'],
  cpu_total_compute: ['cpu_total_compute'],
};

export function groupLabel(group: OverrideGroup, tr: (zh: string, en: string) => string): string {
  switch (group) {
    case 'cni':
      return tr('CNI 网络插件', 'CNI Plugins');
    case 'raw_exec':
      return 'raw_exec';
    case 'docker':
      return tr('Docker 驱动选项', 'Docker Driver Options');
    case 'driver_denylist':
      return tr('驱动禁用列表', 'Driver Denylist');
    case 'node_pool':
      return 'Node Pool';
    case 'cpu_total_compute':
      return tr('CPU 总算力覆盖', 'CPU Total Compute');
  }
}

function clone<T>(v: T): T {
  return v === undefined ? v : JSON.parse(JSON.stringify(v));
}

export function normalizeOverrides(raw: unknown): OverrideGroup[] {
  if (!Array.isArray(raw)) return [];
  return OVERRIDE_GROUPS.filter((g) => raw.includes(g));
}

// composeDraft 生成节点表单显示用的草稿：未覆盖的组取集群默认值，覆盖的组取节点自身值，
// 列表与 Meta 只含节点自己的条目（集群条目单独以“继承”只读行展示）。
export function composeDraft<D extends Record<string, any>>(defaults: D, own: D, overrides: OverrideGroup[]): D {
  const out: Record<string, any> = { ...clone(own) };
  for (const g of OVERRIDE_GROUPS) {
    if (overrides.includes(g)) continue;
    for (const k of GROUP_DRAFT_KEYS[g]) out[k] = clone(defaults[k]);
  }
  return out as D;
}

// toggleOverride 切换某组是否在节点覆盖；开启时从集群默认值起步，恢复继承时回到默认值。
export function toggleOverride<D extends Record<string, any>>(
  draft: D,
  defaults: D,
  overrides: OverrideGroup[],
  group: OverrideGroup,
  on: boolean,
): { draft: D; overrides: OverrideGroup[] } {
  const nextOverrides = on
    ? OVERRIDE_GROUPS.filter((g) => g === group || overrides.includes(g))
    : overrides.filter((g) => g !== group);
  const next: Record<string, any> = { ...draft };
  for (const k of GROUP_DRAFT_KEYS[group]) next[k] = clone(defaults[k]);
  return { draft: next as D, overrides: nextOverrides };
}

// countOverrides 统计各组被多少个 Client 节点覆盖。
export function countOverrides(members: Array<{ role?: string; config?: any }>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const m of members || []) {
    if (m.role === 'server') continue;
    for (const g of normalizeOverrides(m.config?.overrides)) out[g] = (out[g] || 0) + 1;
  }
  return out;
}

// 由表单托管、不应在集群自定义 HCL 中出现的配置（与后端 ValidateClusterCustomHCL 对应）。
const FORM_MANAGED_CLIENT_KEYS: Array<[RegExp, string, string]> = [
  [/^meta\b/, 'Client Meta', 'Client Meta'],
  [/^node_pool\b/, 'Node Pool', 'Node Pool'],
  [/^cpu_total_compute\b/, 'CPU 总算力覆盖', 'CPU Total Compute'],
  [/^host_volume\b/, 'Host Volumes', 'Host Volumes'],
  [/^host_network\b/, 'Host Networks', 'Host Networks'],
  [/^network_interface\b/, '默认指纹网卡', 'Network Interface'],
  [/^preferred_address_family\b/, '优先地址族', 'Preferred Address Family'],
  [/^options\b/, '驱动禁用列表', 'Driver Denylist'],
  [/^cni_(path|config_dir)\b/, 'CNI 网络插件', 'CNI Plugins'],
  [/^artifact\b/, 'Artifact 拉取代理', 'Artifact Proxy'],
];

// formManagedKeysInHCL 粗略识别自定义 HCL 中设置的表单托管项（只看 client 块与 docker/raw_exec 插件块）。
export function formManagedKeysInHCL(hcl: string | undefined, tr: (zh: string, en: string) => string): string[] {
  if (!hcl || !hcl.trim()) return [];
  const found = new Set<string>();
  let depth = 0;
  let clientDepth = -1;
  for (const rawLine of hcl.split(/\r?\n/)) {
    const line = rawLine.replace(/\/\/.*$|#.*$/, '').trim();
    if (!line) continue;
    if (depth === 0) {
      const plugin = line.match(/^plugin\s+"(docker|raw_exec)"/);
      if (plugin) found.add(plugin[1] === 'docker' ? tr('Docker 驱动插件', 'Docker Driver Plugin') : tr('raw_exec 驱动', 'raw_exec Driver'));
      if (/^client\s*\{/.test(line)) clientDepth = 1;
    } else if (clientDepth === 1 && depth === 1) {
      for (const [re, zh, en] of FORM_MANAGED_CLIENT_KEYS) {
        if (re.test(line)) found.add(tr(zh, en));
      }
    }
    for (const ch of line) {
      if (ch === '{') depth++;
      else if (ch === '}') depth--;
    }
    if (depth === 0) clientDepth = -1;
  }
  return Array.from(found).sort();
}
