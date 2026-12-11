import { dashboardClusterPath } from './dashboard.ts';
import { dockerHostPath } from '../features/docker/navigation.ts';
import { infraHostPath } from '../features/hosts/navigation.ts';
import { trText, type Locale } from './locale.ts';
import {
  buildSettingsPath,
  SETTINGS_SEARCH_CATALOG,
  SETTINGS_TABS,
  tabMetaById,
} from './settingsCatalog.ts';

/** 全局搜索结果类别，也是同分时的排列顺序。 */
export type SearchKind = 'setting' | 'page' | 'cluster' | 'host' | 'subpage';

const kindOrder: SearchKind[] = ['setting', 'page', 'cluster', 'host', 'subpage'];

export function searchKindLabel(kind: SearchKind, locale: Locale): string {
  switch (kind) {
    case 'setting':
      return trText('系统设置', 'Settings', locale);
    case 'page':
      return trText('页面', 'Pages', locale);
    case 'cluster':
      return trText('集群', 'Clusters', locale);
    case 'host':
      return trText('主机', 'Hosts', locale);
    case 'subpage':
      return trText('详情页签', 'Views & Tabs', locale);
  }
}

export interface SearchEntry {
  /** 稳定标识，用于「最近访问」，例如 setting:item:cron.timezone、page:/jobs、cluster:c1、host:n1。 */
  id: string;
  kind: SearchKind;
  title: string;
  subtitle?: string;
  /** 标题以外参与匹配的文字，例如英文名、配置键、说明、IP 或备注。 */
  keywords?: string[];
  to: string;
}

export interface SearchGroup {
  kind: SearchKind;
  label: string;
  entries: SearchEntry[];
}

const normalize = (text: string) => text.normalize('NFKC').toLowerCase();
const boundary = /[\s\-_./·（(]/;

/** 字符按顺序出现即可，用于缩写命中英文标题或配置键。 */
function isSubsequence(term: string, text: string): boolean {
  let at = 0;
  for (const char of text) {
    if (char === term[at]) at++;
    if (at === term.length) return true;
  }
  return false;
}

/** 单个关键词得分，0 表示未命中：标题完全相同 > 标题开头 > 标题词开头 > 标题包含 > 其他字段开头 > 其他字段包含 > 标题缩写。 */
function termScore(term: string, title: string, keywords: string[]): number {
  if (title === term) return 100;
  if (title.startsWith(term)) return 80;
  const at = title.indexOf(term);
  if (at > 0 && boundary.test(title[at - 1])) return 70;
  if (at > 0) return 60;
  if (keywords.some((keyword) => keyword.startsWith(term))) return 40;
  // 单个字符在长说明里几乎总能找到，只按开头匹配，避免结果被无关条目淹没。
  if (term.length >= 2 && keywords.some((keyword) => keyword.includes(term))) return 30;
  if (term.length >= 2 && /^[a-z0-9]+$/.test(term) && isSubsequence(term, title)) return 10;
  return 0;
}

/** 按空格拆成多个关键词，全部命中才算匹配；得分为各关键词之和。 */
export function scoreEntry(entry: SearchEntry, query: string): number {
  const terms = normalize(query).split(/\s+/).filter(Boolean);
  if (!terms.length) return 0;
  const title = normalize(entry.title);
  const keywords = [entry.subtitle ?? '', ...(entry.keywords ?? [])].filter(Boolean).map(normalize);
  let total = 0;
  for (const term of terms) {
    const score = termScore(term, title, keywords);
    if (!score) return 0;
    total += score;
  }
  return total;
}

/**
 * 按类别分组的搜索结果：组内按得分、标题长度和标题排序，
 * 组之间按组内最高分排序，最相关的结果总在最上面；每组最多 limit 条。
 */
export function searchEntries(
  entries: SearchEntry[],
  query: string,
  locale: Locale = 'zh',
  limit = 8,
): SearchGroup[] {
  const scored = entries
    .map((entry) => ({ entry, score: scoreEntry(entry, query) }))
    .filter((item) => item.score > 0);
  const groups = kindOrder
    .map((kind) => {
      const items = scored
        .filter((item) => item.entry.kind === kind)
        .sort(
          (a, b) =>
            b.score - a.score ||
            a.entry.title.length - b.entry.title.length ||
            a.entry.title.localeCompare(b.entry.title),
        );
      return {
        kind,
        best: items[0]?.score ?? 0,
        entries: items.slice(0, limit).map((item) => item.entry),
      };
    })
    .filter((group) => group.entries.length > 0);

  return groups
    .sort((a, b) => b.best - a.best || kindOrder.indexOf(a.kind) - kindOrder.indexOf(b.kind))
    .map(({ kind, entries: groupEntries }) => ({
      kind,
      label: searchKindLabel(kind, locale),
      entries: groupEntries,
    }));
}

/** 把「最近访问」里记下的标识换成当前仍存在的条目；已删除或无权限的对象自动略过。 */
export function resolveRecent(ids: string[], entries: SearchEntry[]): SearchEntry[] {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  return ids.map((id) => byId.get(id)).filter((entry): entry is SearchEntry => Boolean(entry));
}

/** 新访问的条目排到最前，去重并截断。 */
export function pushRecent(ids: string[], id: string, max = 6): string[] {
  return [id, ...ids.filter((item) => item !== id)].slice(0, max);
}

/** 判断键盘事件是否为全局搜索快捷键：macOS 用 ⌘K，其他平台用 Ctrl+K。 */
export function isCommandSearchShortcut(
  event: Pick<KeyboardEvent, 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'key' | 'isComposing'>,
  isMac: boolean,
): boolean {
  if (event.isComposing || event.altKey || event.shiftKey) return false;
  const modifier = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  return modifier && event.key.toLowerCase() === 'k';
}

interface PageDestination {
  id: string;
  to: string;
  label: string;
  labelEn: string;
  group: string;
  groupEn: string;
  keywords: string[];
  adminOnly?: boolean;
  primary?: boolean;
}

const PAGE_DESTINATIONS: PageDestination[] = [
  {
    id: 'page:/',
    to: '/',
    label: '总览仪表盘',
    labelEn: 'Dashboard',
    group: '集群工作区',
    groupEn: 'Workspace',
    keywords: ['dashboard', 'overview', 'home', 'alerts', '总览', '仪表盘', '告警'],
    primary: true,
  },
  {
    id: 'page:/infra',
    to: '/infra',
    label: '基础设施',
    labelEn: 'Infrastructure',
    group: '集群工作区',
    groupEn: 'Workspace',
    keywords: ['infra', 'hosts', 'nodes', 'servers', 'firewall', '主机', '节点', '服务器', '防火墙'],
    primary: true,
  },
  {
    id: 'page:/infra?tab=keys',
    to: '/infra?tab=keys',
    label: 'SSH 密钥管理',
    labelEn: 'SSH Keys',
    group: '基础设施',
    groupEn: 'Infrastructure',
    keywords: ['ssh', 'keys', 'private key', 'public key', '密钥', '私钥', '公钥'],
  },
  {
    id: 'page:/docker',
    to: '/docker',
    label: '容器运行时',
    labelEn: 'Docker Runtime',
    group: '集群工作区',
    groupEn: 'Workspace',
    keywords: ['docker', 'container', 'daemon.json', 'cleanup', 'mirror', '容器', '宿主机', '清理'],
    primary: true,
  },
  {
    id: 'page:/docker?tab=clusters',
    to: '/docker?tab=clusters',
    label: '容器集群视图',
    labelEn: 'Docker Cluster View',
    group: '容器运行时',
    groupEn: 'Docker Runtime',
    keywords: ['docker', 'clusters', 'batch', '集群'],
  },
  {
    id: 'page:/nomad',
    to: '/nomad',
    label: 'Nomad 集群',
    labelEn: 'Nomad Clusters',
    group: '集群工作区',
    groupEn: 'Workspace',
    keywords: ['nomad', 'cluster', 'client', 'server', 'raft', 'acl', 'namespace', '集群'],
    primary: true,
  },
  {
    id: 'page:/vault',
    to: '/vault',
    label: 'Vault 集群',
    labelEn: 'Vault Clusters',
    group: '集群工作区',
    groupEn: 'Workspace',
    keywords: ['vault', 'secret', 'kv', 'unseal', 'policy', 'token', '密钥', '解封'],
    primary: true,
  },
  {
    id: 'page:/consul',
    to: '/consul',
    label: 'Consul 集群',
    labelEn: 'Consul Clusters',
    group: '集群工作区',
    groupEn: 'Workspace',
    keywords: ['consul', 'connect', 'mesh', 'dns', 'kv', 'acl', 'intention', '服务发现', '服务网格'],
    primary: true,
  },
  {
    id: 'page:/integrations',
    to: '/integrations',
    label: '集群联动',
    labelEn: 'Integrations',
    group: '集群工作区',
    groupEn: 'Workspace',
    keywords: ['integration', 'oidc', 'jwt', 'workload identity', 'nomad', 'vault', '联动'],
    primary: true,
  },
  {
    id: 'page:/jobs',
    to: '/jobs',
    label: 'Job 中心',
    labelEn: 'Job Center',
    group: '集群工作区',
    groupEn: 'Workspace',
    keywords: ['jobs', 'nomad', 'allocations', 'hcl', 'deploy', '任务', '编排', '工作负载'],
    primary: true,
  },
  {
    id: 'page:/jobs?tab=templates',
    to: '/jobs?tab=templates',
    label: 'Job 模板库',
    labelEn: 'Job Templates',
    group: 'Job 中心',
    groupEn: 'Job Center',
    keywords: ['templates', 'blueprints', 'hcl', 'openresty', 'nginx', 'caddy', 'redis', '模板'],
  },
  {
    id: 'page:/cron',
    to: '/cron',
    label: '定时任务',
    labelEn: 'Cron Jobs',
    group: '系统与管理',
    groupEn: 'Administration',
    keywords: ['cron', 'schedule', 'safekeep', 'backup', 'health check', '定时任务', '灾备', '巡检'],
    primary: true,
  },
  {
    id: 'page:/audit',
    to: '/audit',
    label: '审计日志',
    labelEn: 'Audit Logs',
    group: '系统与管理',
    groupEn: 'Administration',
    keywords: ['audit', 'logs', 'history', 'operations', '审计', '操作记录'],
    primary: true,
  },
  {
    id: 'page:/migration-backup',
    to: '/migration-backup',
    label: '环境迁移',
    labelEn: 'Migration',
    group: '系统与管理',
    groupEn: 'Administration',
    keywords: ['migration', 'backup', 'ndbundle', 'export', 'import', 'restore', '迁移', '备份', '恢复'],
    adminOnly: true,
    primary: true,
  },
  {
    id: 'page:/settings',
    to: '/settings',
    label: '系统设置',
    labelEn: 'Settings',
    group: '系统与管理',
    groupEn: 'Administration',
    keywords: ['settings', 'preferences', 'config', '配置', '偏好'],
    primary: true,
  },
  {
    id: 'page:/accounts',
    to: '/accounts',
    label: '账号与会话',
    labelEn: 'Accounts & Sessions',
    group: '系统与管理',
    groupEn: 'Administration',
    keywords: ['accounts', 'users', 'password', 'sessions', 'roles', 'admin', '账号', '密码', '活跃会话'],
    primary: true,
  },
  {
    id: 'page:/version',
    to: '/version',
    label: '版本与升级',
    labelEn: 'Version & Upgrade',
    group: '系统与管理',
    groupEn: 'Administration',
    keywords: ['version', 'upgrade', 'self-update', 'rollback', 'release', '版本', '升级', '回退'],
    primary: true,
  },
];

export function buildSettingSearchEntries(locale: Locale, isAdmin: boolean): SearchEntry[] {
  const isEn = locale === 'en';
  const rootLabel = trText('系统设置', 'Settings', locale);

  return SETTINGS_SEARCH_CATALOG.filter((item) => !item.adminOnly || isAdmin).map((item): SearchEntry => {
    const tabMeta = tabMetaById(item.tab);
    const tabLabel = isEn ? tabMeta.labelEn : tabMeta.label;
    const title = isEn ? item.labelEn : item.label;
    const altTitle = isEn ? item.label : item.labelEn;
    const tip = isEn ? item.tipEn : item.tip;
    const altTip = isEn ? item.tip : item.tipEn;
    const section = isEn ? item.sectionEn : item.section;

    if (item.isTabSummary) {
      return {
        id: item.id,
        kind: 'setting',
        title,
        subtitle: `${rootLabel} · ${isEn ? tabMeta.label : tabMeta.labelEn}`,
        keywords: [altTitle, tip ?? '', altTip ?? '', ...item.keywords].filter(Boolean),
        to: buildSettingsPath(item.tab),
      };
    }

    const subtitleParts = [rootLabel, tabLabel];
    if (section && section !== tabLabel) subtitleParts.push(section);

    return {
      id: item.id,
      kind: 'setting',
      title,
      subtitle: subtitleParts.join(' · '),
      keywords: [
        altTitle,
        tabMeta.label,
        tabMeta.labelEn,
        tip ?? '',
        altTip ?? '',
        ...item.keywords,
      ].filter(Boolean),
      to: buildSettingsPath(item.tab, item.focusId),
    };
  });
}

export function buildSettingsTabQuickEntries(locale: Locale, isAdmin: boolean): SearchEntry[] {
  const isEn = locale === 'en';
  return SETTINGS_TABS.filter((tab) => !tab.adminOnly || isAdmin).map((tab): SearchEntry => ({
    id: `setting:tab:${tab.id}`,
    kind: 'setting',
    title: isEn ? tab.labelEn : tab.label,
    subtitle: isEn ? tab.descriptionEn : tab.description,
    keywords: tab.keywords,
    to: buildSettingsPath(tab.id),
  }));
}

export function buildPageSearchEntries(locale: Locale, isAdmin: boolean, primaryOnly = false): SearchEntry[] {
  const isEn = locale === 'en';
  return PAGE_DESTINATIONS.filter((item) => (!item.adminOnly || isAdmin) && (!primaryOnly || item.primary)).map(
    (item): SearchEntry => ({
      id: item.id,
      kind: 'page',
      title: isEn ? item.labelEn : item.label,
      subtitle: isEn ? item.groupEn : item.group,
      keywords: [isEn ? item.label : item.labelEn, ...item.keywords],
      to: item.to,
    }),
  );
}

export interface SearchableNode {
  id: string;
  name: string;
  host?: string;
  status?: string;
  notes?: string;
  os_info?: string;
}

export interface SearchableCluster {
  id: string;
  name: string;
  type: string;
  mode?: string;
  version?: string;
  health_status?: string;
  init_state?: string;
  tls_enabled?: boolean;
}

export interface SearchableClusterMember {
  cluster_id: string;
  cluster_name: string;
  cluster_tls_enabled?: boolean;
  node_id: string;
  name: string;
  host?: string;
  role?: string;
}

export function buildEntitySearchEntries(
  nodes: SearchableNode[],
  clusters: SearchableCluster[],
  locale: Locale,
): SearchEntry[] {
  const clusterEntries = clusters
    .filter((cluster) => Boolean(cluster?.id && cluster?.name))
    .map((cluster): SearchEntry => {
      const typeLabel = cluster.type === 'vault' ? 'Vault' : cluster.type === 'consul' ? 'Consul' : 'Nomad';
      const modeLabel = cluster.mode === 'single' ? trText('单机', 'Single', locale) : cluster.mode ? trText('高可用', 'HA', locale) : '';
      const versionLabel = cluster.version ? `v${cluster.version.replace(/^v/, '')}` : '';
      const subtitle = [typeLabel, modeLabel, versionLabel].filter(Boolean).join(' · ');
      return {
        id: `cluster:${cluster.id}`,
        kind: 'cluster',
        title: cluster.name,
        subtitle,
        keywords: [cluster.type, cluster.version ?? '', cluster.health_status ?? '', cluster.mode ?? ''].filter(Boolean),
        to: dashboardClusterPath({ id: cluster.id, type: cluster.type }),
      };
    });

  const hostEntries = nodes
    .filter((node) => Boolean(node?.id && node?.name))
    .map((node): SearchEntry => {
      const statusLabel =
        node.status === 'offline'
          ? trText('离线', 'Offline', locale)
          : node.status === 'online'
            ? trText('在线', 'Online', locale)
            : '';
      const subtitle = [node.host, node.notes, statusLabel].filter(Boolean).join(' · ');
      return {
        id: `host:${node.id}`,
        kind: 'host',
        title: node.name,
        subtitle,
        keywords: [node.host ?? '', node.notes ?? '', node.os_info ?? '', node.status ?? ''].filter(Boolean),
        to: infraHostPath(node.id),
      };
    });

  return [...clusterEntries, ...hostEntries];
}

/** 为动态主机、容器宿主机、集群及其成员节点生成子页签搜索入口，便于直达深层页面。 */
export function buildEntitySubPageEntries(
  nodes: SearchableNode[],
  clusters: SearchableCluster[],
  locale: Locale,
  isAdmin: boolean,
  members: SearchableClusterMember[] = [],
): SearchEntry[] {
  const isEn = locale === 'en';
  const entries: SearchEntry[] = [];

  for (const node of nodes) {
    if (!node?.id || !node?.name) continue;
    const baseKeywords = [node.name, node.host ?? '', node.notes ?? '', node.os_info ?? ''].filter(Boolean);
    const hostSub = [trText('主机详情', 'Host Detail', locale), node.host].filter(Boolean).join(' · ');
    const dockerSub = [trText('容器运行时', 'Docker Runtime', locale), node.host].filter(Boolean).join(' · ');

    const hostTabs: Array<{
      id: string;
      to: string;
      label: string;
      labelEn: string;
      subtitle: string;
      keywords: string[];
      adminOnly?: boolean;
    }> = [
      {
        id: `subpage:host:${node.id}:proxy`,
        to: infraHostPath(node.id, 'proxy'),
        label: '出站代理',
        labelEn: 'Outbound Proxy',
        subtitle: hostSub,
        keywords: ['proxy', 'outbound', 'pkg', 'apt', 'dnf', 'no_proxy', '出站代理', '包管理器代理', '代理'],
      },
      {
        id: `subpage:host:${node.id}:firewall`,
        to: infraHostPath(node.id, 'firewall'),
        label: '防火墙设置',
        labelEn: 'Firewall',
        subtitle: hostSub,
        keywords: ['firewall', 'nftables', 'iptables', 'forward', 'whitelist', '防火墙', '白名单'],
      },
      {
        id: `subpage:host:${node.id}:preflight`,
        to: infraHostPath(node.id, 'preflight'),
        label: '环境预检',
        labelEn: 'Preflight Checks',
        subtitle: hostSub,
        keywords: ['preflight', 'check', 'clock', 'swap', 'selinux', '预检', '环境预检'],
      },
      {
        id: `subpage:host:${node.id}:identity`,
        to: infraHostPath(node.id, 'identity'),
        label: 'SSH 与节点身份',
        labelEn: 'SSH & Host Identity',
        subtitle: hostSub,
        keywords: ['ssh', 'identity', 'machine-id', 'fingerprint', '身份', '密钥', '主机信息'],
      },
      {
        id: `subpage:docker:${node.id}:overview`,
        to: dockerHostPath(node.id, 'overview'),
        label: 'Docker 概览',
        labelEn: 'Docker Overview',
        subtitle: dockerSub,
        keywords: ['docker', 'container', 'runtime', '容器', '宿主机', '概览'],
      },
      {
        id: `subpage:docker:${node.id}:inspect`,
        to: dockerHostPath(node.id, 'inspect'),
        label: 'Docker 巡检与清理',
        labelEn: 'Docker Inspect & Prune',
        subtitle: dockerSub,
        keywords: ['docker', 'inspect', 'prune', 'cleanup', 'images', 'volumes', 'disk', '巡检', '清理', '镜像', '卷'],
      },
      {
        id: `subpage:docker:${node.id}:config`,
        to: dockerHostPath(node.id, 'config'),
        label: 'Docker 配置与升级',
        labelEn: 'Docker Config & Upgrade',
        subtitle: dockerSub,
        keywords: ['docker', 'config', 'upgrade', 'install', 'daemon.json', 'mirror', '配置', '升级', '安装', '镜像加速'],
        adminOnly: true,
      },
      {
        id: `subpage:docker:${node.id}:proxy`,
        to: dockerHostPath(node.id, 'proxy'),
        label: 'Docker 镜像拉取代理',
        labelEn: 'Docker Pull Proxy',
        subtitle: dockerSub,
        keywords: ['docker', 'pull proxy', 'proxy', 'no_proxy', '镜像拉取代理', '拉取代理', '代理'],
        adminOnly: true,
      },
    ];

    for (const tab of hostTabs) {
      if (tab.adminOnly && !isAdmin) continue;
      entries.push({
        id: tab.id,
        kind: 'subpage',
        title: `${node.name} · ${isEn ? tab.labelEn : tab.label}`,
        subtitle: tab.subtitle,
        keywords: [...baseKeywords, tab.label, tab.labelEn, ...tab.keywords],
        to: tab.to,
      });
    }
  }

  for (const cluster of clusters) {
    if (!cluster?.id || !cluster?.name) continue;
    const cid = encodeURIComponent(cluster.id);
    const baseKeywords = [cluster.name, cluster.type, cluster.version ?? '', cluster.mode ?? ''].filter(Boolean);

    if (cluster.type === 'vault') {
      const vaultSub = trText('Vault 集群', 'Vault Cluster', locale);
      const vaultTabs: Array<{
        id: string;
        to: string;
        label: string;
        labelEn: string;
        keywords: string[];
        adminOnly?: boolean;
      }> = [
        {
          id: `subpage:cluster:${cluster.id}:ops`,
          to: `/vault?id=${cid}&tab=ops`,
          label: '集群运维',
          labelEn: 'Cluster Ops',
          keywords: ['ops', 'upgrade', 'cert', 'ca', 'doctor', 'reconcile', '运维', '升级', '证书'],
          adminOnly: true,
        },
        {
          id: `subpage:cluster:${cluster.id}:custody`,
          to: `/vault?id=${cid}&tab=custody`,
          label: '初始化与密钥托管',
          labelEn: 'Init & Key Custody',
          keywords: ['custody', 'unseal', 'shamir', 'rekey', 'root token', '解封', '密钥托管', '初始化'],
        },
        {
          id: `subpage:cluster:${cluster.id}:manage`,
          to: `/vault?id=${cid}&tab=manage`,
          label: 'Auth / Policy / KV',
          labelEn: 'Auth / Policy / KV',
          keywords: ['kv', 'secret', 'auth', 'policy', 'token', 'jwt', 'oidc', '密钥', '策略'],
        },
        {
          id: `subpage:cluster:${cluster.id}:snapshots`,
          to: `/vault?id=${cid}&tab=snapshots`,
          label: 'Raft 快照',
          labelEn: 'Raft Snapshots',
          keywords: ['raft', 'snapshot', 'backup', 'restore', '快照', '备份', '恢复'],
        },
      ];

      for (const tab of vaultTabs) {
        if (tab.adminOnly && !isAdmin) continue;
        entries.push({
          id: tab.id,
          kind: 'subpage',
          title: `${cluster.name} · ${isEn ? tab.labelEn : tab.label}`,
          subtitle: vaultSub,
          keywords: [...baseKeywords, tab.label, tab.labelEn, ...tab.keywords],
          to: tab.to,
        });
      }
      continue;
    }

    const nomadSub = trText('Nomad 集群', 'Nomad Cluster', locale);
    const nomadTabs: Array<{
      id: string;
      to: string;
      label: string;
      labelEn: string;
      keywords: string[];
      adminOnly?: boolean;
    }> = [
      {
        id: `subpage:cluster:${cluster.id}:ops`,
        to: `/nomad?id=${cid}&tab=ops`,
        label: '集群运维',
        labelEn: 'Cluster Ops',
        keywords: ['ops', 'upgrade', 'cert', 'gossip', 'doctor', 'reconcile', '运维', '升级', '证书'],
        adminOnly: true,
      },
      {
        id: `subpage:cluster:${cluster.id}:config`,
        to: `/nomad?id=${cid}&tab=ops&sub=config`,
        label: '集群配置',
        labelEn: 'Cluster Config',
        keywords: ['config', 'cni', 'hcl', 'client defaults', 'telemetry', 'ui', '集群配置', '默认配置'],
        adminOnly: true,
      },
      {
        id: `subpage:cluster:${cluster.id}:proxy`,
        to: `/nomad?id=${cid}&tab=ops&sub=proxy`,
        label: '集群代理',
        labelEn: 'Cluster Proxy',
        keywords: ['proxy', 'cluster proxy', 'no_proxy', '集群代理', '代理'],
        adminOnly: true,
      },
      {
        id: `subpage:cluster:${cluster.id}:workbench`,
        to: `/nomad?id=${cid}&tab=workbench`,
        label: '运行态工作台',
        labelEn: 'Workbench',
        keywords: ['workbench', 'clients', 'servers', 'topology', 'csi', 'variables', 'evaluations', '工作台', '拓扑', '变量'],
      },
      {
        id: `subpage:cluster:${cluster.id}:governance`,
        to: `/nomad?id=${cid}&tab=governance`,
        label: '治理 (Namespace / Pool / ACL)',
        labelEn: 'Governance (Namespace / Pool / ACL)',
        keywords: ['governance', 'namespace', 'node pool', 'acl', 'policy', 'token', 'role', '治理', '命名空间', '节点池'],
      },
      {
        id: `subpage:cluster:${cluster.id}:snapshots`,
        to: `/nomad?id=${cid}&tab=snapshots`,
        label: 'Raft 快照',
        labelEn: 'Raft Snapshots',
        keywords: ['raft', 'snapshot', 'backup', 'restore', '快照', '备份', '恢复'],
      },
      {
        id: `subpage:cluster:${cluster.id}:jobs`,
        to: `/jobs?cluster_id=${cid}`,
        label: 'Job 中心',
        labelEn: 'Job Center',
        keywords: ['jobs', 'allocations', 'workload', 'deploy', '任务', '工作负载'],
      },
      {
        id: `subpage:cluster:${cluster.id}:docker`,
        to: `/docker?tab=clusters&cluster=${cid}`,
        label: 'Docker 集群策略',
        labelEn: 'Docker Cluster Policy',
        keywords: ['docker', 'template', 'rolling upgrade', '集群策略', '模板', '滚动升级'],
      },
    ];

    for (const tab of nomadTabs) {
      if (tab.adminOnly && !isAdmin) continue;
      entries.push({
        id: tab.id,
        kind: 'subpage',
        title: `${cluster.name} · ${isEn ? tab.labelEn : tab.label}`,
        subtitle: nomadSub,
        keywords: [...baseKeywords, tab.label, tab.labelEn, ...tab.keywords],
        to: tab.to,
      });
    }
  }

  if (isAdmin) {
    for (const member of members) {
      if (!member?.cluster_id || !member?.node_id || !member?.name) continue;
      const cid = encodeURIComponent(member.cluster_id);
      const nid = encodeURIComponent(member.node_id);
      const baseKeywords = [member.name, member.cluster_name, member.host ?? '', member.role ?? '', 'nomad'].filter(Boolean);
      const memberSub = [member.cluster_name, trText('Nomad 节点', 'Nomad Node', locale), member.host].filter(Boolean).join(' · ');

      entries.push({
        id: `subpage:member:${member.cluster_id}:${member.node_id}:config`,
        kind: 'subpage',
        title: `${member.name} · ${trText('节点插件与配置', 'Node Plugins & Config', locale)}`,
        subtitle: memberSub,
        keywords: [...baseKeywords, '节点配置', '插件', 'node config', 'plugins', 'cni', 'host volume', 'hcl'],
        to: `/nomad?id=${cid}&node=${nid}`,
      });

      if (member.role !== 'server' || member.cluster_tls_enabled) {
        entries.push({
          id: `subpage:member:${member.cluster_id}:${member.node_id}:proxy`,
          kind: 'subpage',
          title: `${member.name} · ${trText('节点代理与安全', 'Node Proxy & Security', locale)}`,
          subtitle: memberSub,
          keywords: [...baseKeywords, '节点代理与安全', '代理与安全', 'Artifact 拉取代理', '代理', 'proxy', 'artifact', 'no_proxy', 'tls', 'san'],
          to: `/nomad?id=${cid}&node=${nid}&node_tab=proxy`,
        });
      }
    }
  }

  return entries;
}
