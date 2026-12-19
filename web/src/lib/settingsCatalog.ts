import { trText, type Locale } from './locale.ts';
import { SMTP_RULE_GROUPS } from './notify.ts';
import { TIME_ZONE_OPTIONS } from './timezones.ts';

export type SettingsTabId =
  | 'general'
  | 'releases'
  | 'cache'
  | 'clusters'
  | 'proxy'
  | 'notifications'
  | 'editor'
  | 'security';

export type SettingGroup = 'general' | 'releases' | 'clusters';

export interface SettingsTabMeta {
  id: SettingsTabId;
  label: string;
  labelEn: string;
  description: string;
  descriptionEn: string;
  keywords: string[];
  adminOnly?: boolean;
}

export interface SettingItemMeta {
  key: string;
  group: SettingGroup;
  label: string;
  labelEn: string;
  tip?: string;
  tipEn?: string;
  keywords?: string[];
  type: 'number' | 'text' | 'bool' | 'textarea' | 'select' | 'duration';
  options?: string[];
}

export interface SettingSearchRecord {
  id: string;
  tab: SettingsTabId;
  focusId: string;
  label: string;
  labelEn: string;
  section?: string;
  sectionEn?: string;
  tip?: string;
  tipEn?: string;
  keywords: string[];
  adminOnly?: boolean;
  isTabSummary?: boolean;
}

export const SETTINGS_TAB_IDS = [
  'general',
  'releases',
  'cache',
  'clusters',
  'proxy',
  'notifications',
  'editor',
  'security',
] as const;

export const SETTINGS_TABS: SettingsTabMeta[] = [
  {
    id: 'general',
    label: '基础与调度',
    labelEn: 'General',
    description: '时区、主机磁盘路径与告警阈值、SSH 超时并发、登录会话与日志保留天数',
    descriptionEn: 'Timezone, host disk defaults & thresholds, SSH timeout/concurrency, sessions, and log retention',
    keywords: ['general', 'basic', 'cron', 'timezone', 'disk', 'ssh', 'session', 'audit', 'ops', 'retention', '基础', '调度', '时区', '磁盘', '会话', '保留'],
  },
  {
    id: 'releases',
    label: '版本与分发源',
    labelEn: 'Releases',
    description: 'Nomad / Vault / Docker 默认版本、HashiCorp 镜像源、CNI 校验和、缓存保留、限速与自更新通道',
    descriptionEn: 'Default Nomad / Vault / Docker versions, HashiCorp mirror, CNI checksums, cache retention, rate limits, and self-update channel',
    keywords: ['release', 'version', 'mirror', 'cni', 'checksum', 'cache', 'rate', 'upgrade', 'self-update', 'channel', '版本', '镜像源', '分发', '限速', '自更新'],
  },
  {
    id: 'cache',
    label: '安装包缓存',
    labelEn: 'Release Cache',
    description: '查看控制面缓存的 Nomad / Vault / CNI / Docker 安装包、占用空间与手动清理',
    descriptionEn: 'View cached Nomad / Vault / CNI / Docker packages, disk usage, and manual cleanup',
    keywords: ['release cache', 'package', 'cleanup', 'disk', 'download', '缓存', '安装包', '清理', '磁盘空间'],
  },
  {
    id: 'clusters',
    label: '集群与快照',
    labelEn: 'Clusters & Snapshots',
    description: 'Raft 快照目录与保留数、证书到期预警天数、资源采样间隔、终端超时与 Grafana 模板',
    descriptionEn: 'Raft snapshot storage and retention, cert expiry alerts, Nomad stats interval, terminal timeouts, and Grafana URL template',
    keywords: ['cluster', 'raft', 'snapshot', 'cert', 'certificate', 'mtls', 'exec', 'terminal', 'grafana', 'docker', '集群', '快照', '证书', '终端', '监控'],
  },
  {
    id: 'proxy',
    label: '下载代理',
    labelEn: 'Download Proxy',
    description: '控制面 HTTP / HTTPS / SOCKS5 代理地址、认证、直连例外（no_proxy）与适用范围',
    descriptionEn: 'Control-plane HTTP / HTTPS / SOCKS5 outbound proxy, credentials, no_proxy bypass list, and scope switches',
    keywords: ['proxy', 'http', 'https', 'socks5', 'no_proxy', 'outbound', '代理', '下载代理', '控制面代理', '直连'],
  },
  {
    id: 'notifications',
    label: '消息通知',
    labelEn: 'Notifications',
    description: 'SMTP 邮件服务器配置、发件人/收件人、测试邮件与集群/巡检/安全事件订阅规则',
    descriptionEn: 'SMTP mail relay, sender/recipients, test email, and event notification subscription rules',
    keywords: ['smtp', 'mail', 'email', 'alert', 'notify', 'notification', '邮件', '通知', '告警', '收件人'],
  },
  {
    id: 'editor',
    label: '编辑器偏好',
    labelEn: 'Editor Preferences',
    description: '多行文本框 Vim 键位模式与 Tab 键缩进方式（仅保存在当前浏览器）',
    descriptionEn: 'Vim keybindings and Tab indentation for multiline editors (saved locally in this browser)',
    keywords: ['editor', 'vim', 'tab', 'indent', 'indentation', 'spaces', 'hcl', '编辑器', '缩进', '空格'],
  },
  {
    id: 'security',
    label: '主密钥与安全',
    labelEn: 'Master Key & Security',
    description: '配置外部访问地址（public_url）、Origin 来源校验策略，以及查看/轮换数据库主密钥',
    descriptionEn: 'Configure external public URL, Origin validation policy, and inspect/rotate the AES-GCM database master key',
    keywords: ['master key', 'rotate', 'rotation', 'aes', 'encryption', 'security', 'public_url', 'origin', 'cors', 'csrf', 'proxy', 'traefik', '主密钥', '轮换', '加密', '安全', '访问地址', '来源校验', '反向代理', '白名单'],
    adminOnly: true,
  },
];

export const SETTING_ITEMS: SettingItemMeta[] = [
  {
    key: 'cron.timezone',
    group: 'general',
    label: '定时任务时区',
    labelEn: 'Cron Timezone',
    tip: '内置和自定义 Cron 任务的触发时区，支持搜索完整时区列表，例如 Asia/Shanghai 或 UTC。',
    tipEn: 'Timezone for built-in and custom cron jobs. Search the full timezone list, e.g. Asia/Shanghai or UTC.',
    keywords: ['timezone', 'tz', 'cron', 'utc', 'asia/shanghai', '时区', '定时任务'],
    type: 'select',
    options: TIME_ZONE_OPTIONS,
  },
  {
    key: 'node.disk_default_path',
    group: 'general',
    label: '主机默认展示磁盘路径',
    labelEn: 'Default Host Disk Path',
    tip: '在主机列表与概览默认展示哪一个目录所在的挂载分区（默认 /，例如 /data 或 /var/lib/docker；按最长挂载前缀自动匹配）。',
    tipEn: 'Default host path whose backing disk mount is shown in host list & overview (default /, e.g. /data or /var/lib/docker; matched by longest mount prefix).',
    keywords: ['disk', 'mount', 'path', 'storage', '磁盘', '挂载', '路径'],
    type: 'text',
  },
  {
    key: 'node.disk_alert_threshold',
    group: 'general',
    label: '主机磁盘告警阈值（%）',
    labelEn: 'Host Disk Alert Threshold (%)',
    tip: '定时健康巡检检测到物理分区使用率达到该百分比时触发警告与 SMTP 通知（范围 50～99，默认 85%）。',
    tipEn: 'Trigger warning & SMTP alert when a host disk mount exceeds this usage percentage (50–99, default 85%).',
    keywords: ['disk', 'alert', 'threshold', 'usage', '磁盘告警', '阈值', '空间不足'],
    type: 'number',
  },
  {
    key: 'ssh.timeout_sec',
    group: 'general',
    label: 'SSH 连接超时（秒）',
    labelEn: 'SSH Connect Timeout (sec)',
    keywords: ['ssh', 'timeout', '超时'],
    type: 'number',
  },
  {
    key: 'ssh.max_concurrency',
    group: 'general',
    label: 'SSH 最大并发（需重启）',
    labelEn: 'SSH Max Concurrency (restart req.)',
    keywords: ['ssh', 'concurrency', 'parallel', '并发'],
    type: 'number',
  },
  {
    key: 'auth.session_ttl',
    group: 'general',
    label: '会话绝对有效期',
    labelEn: 'Session Max TTL',
    tip: '单次登录会话最长有效时间（默认 30 天，范围 1 小时～400 天，对齐浏览器 Cookie 上限），到期必须重新登录；仅对新登录生效。',
    tipEn: 'Maximum lifetime of a login session before re-authentication is required (default 30 days, range 1 hour to 400 days to match browser cookie limits). Applies to new logins.',
    keywords: ['auth', 'session', 'ttl', 'login', 'expire', 'duration', '会话', '登录有效期', '绝对有效期'],
    type: 'duration',
  },
  {
    key: 'auth.session_idle',
    group: 'general',
    label: '会话空闲超时',
    labelEn: 'Session Idle Timeout',
    tip: '连续无操作超过该时长后会话自动失效（默认 1 天，至少 5 分钟且不能大于会话绝对有效期）；实时生效。',
    tipEn: 'Session expires after this period of inactivity (default 1 day, minimum 5 minutes, and at most Session Max TTL). Takes effect immediately.',
    keywords: ['auth', 'session', 'idle', 'timeout', 'duration', '空闲超时'],
    type: 'duration',
  },
  {
    key: 'auth.host_terminal_verify_minutes',
    group: 'general',
    label: '主机终端密码验证有效期（分钟）',
    labelEn: 'Host Terminal Password Verification (min)',
    tip: '同一登录会话在输入管理端密码后，有效期内可再次打开主机终端。默认 10 分钟，范围 1～1440 分钟。',
    tipEn: 'After entering your management password, this login session can open host terminals until verification expires. Default: 10 minutes. Range: 1–1440.',
    keywords: ['terminal', 'ssh', 'password', 'verify', '主机终端', '密码验证'],
    type: 'number',
  },
  {
    key: 'audit.retention_days',
    group: 'general',
    label: '审计日志保留天数',
    labelEn: 'Audit Log Retention (days)',
    keywords: ['audit', 'retention', 'days', '审计', '保留天数'],
    type: 'number',
  },
  {
    key: 'ops.retention_days',
    group: 'general',
    label: '运维日志保留天数',
    labelEn: 'Ops Log Retention (days)',
    keywords: ['ops', 'operation', 'retention', 'days', '运维日志', '保留天数'],
    type: 'number',
  },

  {
    key: 'defaults.nomad_version',
    group: 'releases',
    label: '默认 Nomad 版本',
    labelEn: 'Default Nomad Version',
    tip: '填 latest 可自动解析 HashiCorp 最新稳定版，或指定具体版本号。',
    tipEn: 'Use "latest" for latest stable HashiCorp release or specify an exact version.',
    keywords: ['nomad', 'version', 'default', 'latest', '默认版本'],
    type: 'text',
  },
  {
    key: 'defaults.vault_version',
    group: 'releases',
    label: '默认 Vault 版本',
    labelEn: 'Default Vault Version',
    tip: '填 latest 可自动解析 HashiCorp 最新稳定版，或指定具体版本号。',
    tipEn: 'Use "latest" for latest stable HashiCorp release or specify an exact version.',
    keywords: ['vault', 'version', 'default', 'latest', '默认版本'],
    type: 'text',
  },
  {
    key: 'defaults.consul_version',
    group: 'releases',
    label: '默认 Consul 版本',
    labelEn: 'Default Consul Version',
    tip: '填 latest 可自动解析 HashiCorp 最新稳定版，或指定具体版本号。',
    tipEn: 'Use "latest" for latest stable HashiCorp release or specify an exact version.',
    keywords: ['consul', 'version', 'default', 'latest', '默认版本'],
    type: 'text',
  },
  {
    key: 'defaults.docker_version',
    group: 'releases',
    label: '默认 Docker 版本',
    labelEn: 'Default Docker Version',
    keywords: ['docker', 'version', 'default', '默认版本'],
    type: 'text',
  },
  {
    key: 'release.mirror_url',
    group: 'releases',
    label: 'HashiCorp 镜像源 URL',
    labelEn: 'HashiCorp Mirror URL',
    tip: '覆盖默认 releases.hashicorp.com 地址，适合内网制品库或反代加速。',
    tipEn: 'Override default releases.hashicorp.com URL for internal registries or mirrors.',
    keywords: ['hashicorp', 'mirror', 'url', 'registry', 'releases.hashicorp.com', '镜像源', '反代'],
    type: 'text',
  },
  {
    key: 'release.cni_checksums',
    group: 'releases',
    label: '自定义 CNI 插件校验和 (JSON)',
    labelEn: 'Custom CNI Plugin Checksums (JSON)',
    tip: '按 {"v1.11.0":{"amd64":"<sha256>","arm64":"<sha256>"}} 格式登记额外的 containernetworking/plugins 版本校验和，与内置版本合并展示。',
    tipEn: 'Register extra containernetworking/plugins checksums as {"v1.11.0":{"amd64":"<sha256>","arm64":"<sha256>"}}.',
    keywords: ['cni', 'checksum', 'sha256', 'plugins', 'json', '校验和'],
    type: 'textarea',
  },
  {
    key: 'release.cache_retention_days',
    group: 'releases',
    label: '安装包缓存未使用保留天数',
    labelEn: 'Release Cache Unused Retention (days)',
    tip: '超过该天数未使用、且没有集群或主机在用的安装包缓存，会被「安装包缓存清理」定时任务删除（默认 90 天，范围 7～3650）。',
    tipEn: 'Cached packages unused for this many days and not in use by any cluster or host are deleted by the Release Cache Cleanup job (default 90, range 7–3650).',
    keywords: ['cache', 'release', 'retention', 'cleanup', '安装包缓存', '保留天数'],
    type: 'number',
  },
  {
    key: 'release.transfer_rate_limit',
    group: 'releases',
    label: '分发限速（字节/秒，0=不限）',
    labelEn: 'Transfer Rate Limit (B/s, 0=unlimited)',
    tip: '限制控制面向节点 SFTP 分发安装包时的带宽上限。',
    tipEn: 'Bandwidth cap for SFTP package distribution to target hosts.',
    keywords: ['transfer', 'rate', 'limit', 'bandwidth', 'sftp', '限速', '带宽'],
    type: 'number',
  },
  {
    key: 'upgrade.max_minor_skip',
    group: 'releases',
    label: '滚动升级允许跨小版本上限',
    labelEn: 'Max Minor Version Skip on Upgrade',
    tip: '例如设为 2 时，不允许从 1.7 直接跨 3 个次版本升到 1.10，防止 Raft 状态机不兼容。',
    tipEn: 'Prevents skipping too many minor versions in one rolling upgrade (e.g., 1.7 → 1.10) to protect Raft compatibility.',
    keywords: ['upgrade', 'minor', 'skip', 'raft', '滚动升级', '跨版本'],
    type: 'number',
  },
  {
    key: 'self_update.channel',
    group: 'releases',
    label: '自更新发布通道',
    labelEn: 'Self-Update Channel',
    keywords: ['self_update', 'channel', 'stable', 'prerelease', '自更新', '通道'],
    type: 'select',
    options: ['stable', 'prerelease'],
  },
  {
    key: 'self_update.backup_retention',
    group: 'releases',
    label: '升级前数据库备份保留份数',
    labelEn: 'Pre-Update DB Backup Retention',
    keywords: ['self_update', 'backup', 'retention', 'db', '升级前备份', '数据库备份'],
    type: 'number',
  },

  {
    key: 'snapshot.retention_count',
    group: 'clusters',
    label: '定时快照默认保留份数',
    labelEn: 'Scheduled Snapshot Retention',
    keywords: ['snapshot', 'raft', 'retention', 'count', '快照', '保留份数'],
    type: 'number',
  },
  {
    key: 'snapshot.dir',
    group: 'clusters',
    label: '快照存储目录（留空为默认）',
    labelEn: 'Snapshot Storage Dir (blank = default)',
    keywords: ['snapshot', 'dir', 'directory', 'path', '快照目录'],
    type: 'text',
  },
  {
    key: 'cert.alert_days',
    group: 'clusters',
    label: '证书到期预警天数',
    labelEn: 'Cert Expiry Alert Threshold (days)',
    tip: 'mTLS 证书剩余有效期低于该天数时将在仪表盘预警。',
    tipEn: 'Dashboard warns when mTLS certificate remaining validity drops below this threshold.',
    keywords: ['cert', 'certificate', 'mtls', 'expiry', 'alert', '证书', '预警天数'],
    type: 'number',
  },
  {
    key: 'nomad.stats_interval_seconds',
    group: 'clusters',
    label: 'Nomad 资源采样间隔（秒）',
    labelEn: 'Nomad Stats Interval (sec)',
    keywords: ['nomad', 'stats', 'metrics', 'interval', '采样间隔'],
    type: 'number',
  },
  {
    key: 'nomad.exec_idle_minutes',
    group: 'clusters',
    label: '终端空闲超时（分钟）',
    labelEn: 'Terminal Idle Timeout (min)',
    keywords: ['nomad', 'exec', 'terminal', 'idle', 'timeout', '终端超时'],
    type: 'number',
  },
  {
    key: 'nomad.exec_max_minutes',
    group: 'clusters',
    label: '终端最长运行时间（分钟）',
    labelEn: 'Terminal Max Duration (min)',
    keywords: ['nomad', 'exec', 'terminal', 'max', 'duration', '终端最长'],
    type: 'number',
  },
  {
    key: 'observability.grafana_url_template',
    group: 'clusters',
    label: 'Grafana 跳转链接模板',
    labelEn: 'Grafana URL Template',
    keywords: ['observability', 'grafana', 'url', 'template', '监控'],
    type: 'text',
  },
  {
    key: 'docker.test_image',
    group: 'clusters',
    label: 'Docker 代理测试镜像',
    labelEn: 'Docker Proxy Test Image',
    keywords: ['docker', 'test', 'image', 'proxy', '测试镜像'],
    type: 'text',
  },
];

export function settingFocusId(key: string): string {
  return `setting-${key}`;
}

export function buildSettingsPath(tab: SettingsTabId, focusId?: string): string {
  const params = new URLSearchParams();
  if (tab !== 'general') params.set('tab', tab);
  if (focusId) params.set('focus', focusId);
  const query = params.toString();
  return `/settings${query ? `?${query}` : ''}`;
}

const CUSTOM_TAB_RECORDS: SettingSearchRecord[] = [
  // cache tab
  {
    id: 'setting:cache:overview',
    tab: 'cache',
    focusId: 'cache-overview',
    label: '安装包缓存列表与立即清理',
    labelEn: 'Release Cache Overview & Cleanup',
    section: '安装包缓存',
    sectionEn: 'Release Cache',
    tip: '查看控制面已缓存的 Nomad、Vault、CNI 与 Docker 安装包，执行手动清理',
    tipEn: 'Inspect cached Nomad, Vault, CNI, and Docker binaries and run manual cleanup',
    keywords: ['cache', 'release', 'cleanup', 'delete', 'packages', 'disk', '清理', '缓存总大小', '释放空间'],
  },

  // proxy tab
  {
    id: 'setting:proxy:mode',
    tab: 'proxy',
    focusId: 'proxy-mode',
    label: '出站方式（直连 / 自定义下载代理）',
    labelEn: 'Outbound Mode (Direct / Custom Proxy)',
    section: '下载代理',
    sectionEn: 'Download Proxy',
    tip: '切换直连网络或自定义 HTTP / HTTPS / SOCKS5 控制面代理',
    tipEn: 'Switch between direct network and custom HTTP / HTTPS / SOCKS5 control-plane proxy',
    keywords: ['proxy', 'direct', 'custom', 'mode', 'outbound', '直连网络', '自定义下载代理', '出站方式'],
  },
  {
    id: 'setting:proxy:endpoint',
    tab: 'proxy',
    focusId: 'proxy-endpoint',
    label: '代理服务器地址（协议 / 主机 / 端口）',
    labelEn: 'Proxy Server Endpoint (Protocol / Host / Port)',
    section: '下载代理',
    sectionEn: 'Download Proxy',
    tip: '配置 HTTP / HTTPS / SOCKS5 协议、主机地址与端口，支持粘贴代理 URL 自动拆分',
    tipEn: 'Configure HTTP / HTTPS / SOCKS5 protocol, host, and port; paste proxy URL to auto-split',
    keywords: ['proxy', 'protocol', 'host', 'port', 'http', 'https', 'socks5', '协议', '主机地址', '端口'],
  },
  {
    id: 'setting:proxy:auth',
    tab: 'proxy',
    focusId: 'proxy-auth',
    label: '代理身份认证与直连例外（no_proxy）',
    labelEn: 'Proxy Auth & Bypass List (no_proxy)',
    section: '下载代理',
    sectionEn: 'Download Proxy',
    tip: '配置代理用户名、密码与不经过代理直连的主机/CIDR 列表',
    tipEn: 'Configure proxy username, password, and no_proxy bypass hostnames or CIDRs',
    keywords: ['proxy', 'username', 'password', 'no_proxy', 'bypass', 'cidr', '用户名', '密码', '直连例外'],
  },
  {
    id: 'setting:proxy:scope',
    tab: 'proxy',
    focusId: 'proxy-scope',
    label: '按场景启用下载代理（Nomad / Vault / Consul / Docker / 自更新）',
    labelEn: 'Proxy Scope (Nomad / Vault / Consul / Docker / Self-Update)',
    section: '下载代理',
    sectionEn: 'Download Proxy',
    tip: '分别控制 Nomad 集群、Vault 集群、Consul 集群、Docker 安装与控制面 GitHub 自更新是否使用系统代理',
    tipEn: 'Control proxy usage independently for Nomad, Vault, Consul, Docker install, and GitHub self-update',
    keywords: ['proxy', 'scope', 'nomad', 'vault', 'consul', 'docker', 'self_update', 'github', '适用范围', '场景'],
  },
  {
    id: 'setting:proxy:test',
    tab: 'proxy',
    focusId: 'proxy-actions',
    label: '测试下载代理连通性',
    labelEn: 'Test Download Proxy Connectivity',
    section: '下载代理',
    sectionEn: 'Download Proxy',
    keywords: ['proxy', 'test', 'check', 'connectivity', 'exit ip', '测试代理', '连通性'],
  },

  // notifications tab
  {
    id: 'setting:notifications:enabled',
    tab: 'notifications',
    focusId: 'smtp-enabled',
    label: '启用 SMTP 邮件通知',
    labelEn: 'Enable SMTP Email Notifications',
    section: '消息通知',
    sectionEn: 'Notifications',
    tip: '开启或关闭控制面 SMTP 异步邮件告警推送',
    tipEn: 'Toggle async outbound SMTP email alerts for control-plane events',
    keywords: ['smtp', 'email', 'mail', 'enable', 'notify', '启用邮件通知', '邮件开关'],
  },
  {
    id: 'setting:notifications:server',
    tab: 'notifications',
    focusId: 'smtp-server',
    label: 'SMTP 服务器与收发件设置',
    labelEn: 'SMTP Relay & Recipients',
    section: '消息通知',
    sectionEn: 'Notifications',
    tip: '配置 SMTP 服务器地址、端口、STARTTLS/TLS 加密、用户名密码、发件人、主题前缀与收件人邮箱',
    tipEn: 'Configure SMTP host, port, STARTTLS/TLS encryption, credentials, From address, subject prefix, and recipients',
    keywords: [
      'smtp', 'host', 'port', 'tls', 'starttls', 'ssl', 'username', 'password', 'from', 'to', 'recipient', 'subject', 'skip_tls_verify',
      '服务器地址', '端口', '加密方式', '用户名', '密码', '授权码', '发件人', '主题前缀', '收件人', '跳过 TLS',
    ],
  },
  {
    id: 'setting:notifications:rules',
    tab: 'notifications',
    focusId: 'smtp-rules',
    label: '消息事件通知订阅规则',
    labelEn: 'Event Notification Subscriptions',
    section: '消息通知',
    sectionEn: 'Notifications',
    tip: '按备份迁移、定时巡检、异步运维与安全事件分组配置告警策略',
    tipEn: 'Configure alert policies across backup, scheduled checks, operation tasks, and security events',
    keywords: ['smtp', 'events', 'rules', 'alerts', 'subscribe', '通知事件', '告警策略', '订阅'],
  },
  ...SMTP_RULE_GROUPS.flatMap((group): SettingSearchRecord[] =>
    group.items.map((item) => ({
      id: `setting:notifications:rule:${item.key}`,
      tab: 'notifications',
      focusId: `smtp-rule-${item.key}`,
      label: item.labelZh,
      labelEn: item.labelEn,
      section: group.titleZh,
      sectionEn: group.titleEn,
      tip: item.descZh,
      tipEn: item.descEn,
      keywords: ['smtp', 'notify', 'event', 'alert', item.key, group.titleZh, group.titleEn],
    })),
  ),
  {
    id: 'setting:notifications:test',
    tab: 'notifications',
    focusId: 'smtp-actions',
    label: '发送测试邮件',
    labelEn: 'Send Test Email',
    section: '消息通知',
    sectionEn: 'Notifications',
    keywords: ['smtp', 'test', 'email', '测试邮件'],
  },

  // editor tab
  {
    id: 'setting:editor:vim',
    tab: 'editor',
    focusId: 'editor-vim',
    label: '多行文本框 Vim 模式',
    labelEn: 'Vim Mode for Multiline Editors',
    section: '编辑器偏好',
    sectionEn: 'Editor Preferences',
    tip: '全站多行文本框与 HCL / JSON 代码编辑器启用 Vim 键位（保存在当前浏览器）',
    tipEn: 'Enable Vim keybindings for multiline editors and HCL / JSON code editors (browser-local)',
    keywords: ['vim', 'editor', 'keybindings', 'normal', 'insert', 'visual', 'hcl', 'json', '编辑器'],
  },
  {
    id: 'setting:editor:tab',
    tab: 'editor',
    focusId: 'editor-tab-mode',
    label: 'Tab 键缩进方式',
    labelEn: 'Tab Key Indentation',
    section: '编辑器偏好',
    sectionEn: 'Editor Preferences',
    tip: '设置多行文本框与代码编辑器按 Tab / Shift+Tab 时插入 2 个空格或 Tab 字符',
    tipEn: 'Choose 2 spaces or Tab character when pressing Tab / Shift+Tab in editors',
    keywords: ['tab', 'indent', 'indentation', 'spaces', 'editor', '缩进', '空格'],
  },

  // security tab
  {
    id: 'setting:security:origin-mode',
    tab: 'security',
    focusId: 'security-origin-mode',
    label: 'Origin 来源校验模式',
    labelEn: 'Origin Validation Mode',
    section: '主密钥与安全',
    sectionEn: 'Master Key & Security',
    tip: '控制写操作与终端 WebSocket 允许哪些浏览器来源：兼容本机与白名单，或严格仅认配置来源',
    tipEn: 'Choose whether state-changing requests and terminal WebSockets accept local interface origins plus allowlist, or configured origins only',
    keywords: ['origin', 'security.origin_mode', 'strict', 'compat', 'csrf', 'cors', 'traefik', 'proxy', '来源', '严格模式', '兼容', '反向代理'],
    adminOnly: true,
  },
  {
    id: 'setting:security:public-url',
    tab: 'security',
    focusId: 'security-public-url',
    label: '主外部访问地址 (public_url)',
    labelEn: 'Primary Public URL (public_url)',
    section: '主密钥与安全',
    sectionEn: 'Master Key & Security',
    tip: '反向代理或域名访问控制面时使用的主外部 Origin（例如 https://ndeck.lan.rustez.cc），保存后立即生效',
    tipEn: 'Primary external Origin used to reach the UI behind a reverse proxy (e.g. https://ndeck.lan.rustez.cc); takes effect immediately',
    keywords: ['public_url', 'server.public_url', 'url', 'domain', 'origin', 'traefik', 'nginx', 'proxy', '外部访问地址', '域名', '反向代理'],
    adminOnly: true,
  },
  {
    id: 'setting:security:allowed-origins',
    tab: 'security',
    focusId: 'security-allowed-origins',
    label: '额外允许来源 (allowed_origins)',
    labelEn: 'Extra Allowed Origins',
    section: '主密钥与安全',
    sectionEn: 'Master Key & Security',
    tip: '附加允许的浏览器来源白名单（如多个域名或备用反代入口），支持换行或逗号分隔',
    tipEn: 'Additional allowed browser origins (such as multiple domains or backup proxy URLs), separated by newlines or commas',
    keywords: ['allowed_origins', 'security.allowed_origins', 'whitelist', 'origin', '白名单', '允许来源'],
    adminOnly: true,
  },
  {
    id: 'setting:security:master-key',
    tab: 'security',
    focusId: 'security-master-key',
    label: '主密钥状态与在线轮换',
    labelEn: 'Master Key Status & Rotation',
    section: '主密钥与安全',
    sectionEn: 'Master Key & Security',
    tip: '查看当前 AES-GCM 主密钥、待轮换新密钥并发起在线轮换重加密',
    tipEn: 'View active and pending AES-GCM master keys and start online re-encryption rotation',
    keywords: ['master key', 'rotate', 'rotation', 'aes', 'gcm', 'reencrypt', '主密钥', '轮换', '密文'],
    adminOnly: true,
  },
];

export const SETTINGS_SEARCH_CATALOG: SettingSearchRecord[] = [
  ...SETTINGS_TABS.map(
    (tab): SettingSearchRecord => ({
      id: `setting:tab:${tab.id}`,
      tab: tab.id,
      focusId: `tab-${tab.id}`,
      label: tab.label,
      labelEn: tab.labelEn,
      tip: tab.description,
      tipEn: tab.descriptionEn,
      keywords: tab.keywords,
      adminOnly: tab.adminOnly,
      isTabSummary: true,
    }),
  ),
  ...SETTING_ITEMS.map(
    (item): SettingSearchRecord => ({
      id: `setting:item:${item.key}`,
      tab: item.group,
      focusId: settingFocusId(item.key),
      label: item.label,
      labelEn: item.labelEn,
      tip: item.tip,
      tipEn: item.tipEn,
      keywords: [item.key, ...(item.keywords || [])],
    }),
  ),
  ...CUSTOM_TAB_RECORDS,
];

export function tabMetaById(id: SettingsTabId): SettingsTabMeta {
  return SETTINGS_TABS.find((t) => t.id === id) || SETTINGS_TABS[0];
}

export interface SettingsFilterResult {
  active: boolean;
  matchedFocusIds: Set<string>;
  matchedTabs: SettingsTabId[];
  countsByTab: Partial<Record<SettingsTabId, number>>;
  totalMatches: number;
}

const normalize = (text: string) => text.normalize('NFKC').toLowerCase();

/** 在系统设置页内按多关键词实时检索全部标签页的设置项，并返回各标签页命中数与锚点集合。 */
export function filterSettingsCatalog(
  query: string,
  locale: Locale,
  isAdmin: boolean,
): SettingsFilterResult {
  const terms = normalize(query).split(/\s+/).filter(Boolean);
  if (terms.length === 0) {
    return {
      active: false,
      matchedFocusIds: new Set(),
      matchedTabs: [],
      countsByTab: {},
      totalMatches: 0,
    };
  }

  const matchedFocusIds = new Set<string>();
  const countsByTab: Partial<Record<SettingsTabId, number>> = {};
  const tabHits = new Set<SettingsTabId>();
  let totalMatches = 0;

  for (const record of SETTINGS_SEARCH_CATALOG) {
    if (record.adminOnly && !isAdmin) continue;
    if (record.isTabSummary) continue;
    const tabMeta = tabMetaById(record.tab);
    const haystack = normalize(
      [
        record.label,
        record.labelEn,
        record.section || '',
        record.sectionEn || '',
        record.tip || '',
        record.tipEn || '',
        tabMeta.label,
        tabMeta.labelEn,
        ...record.keywords,
      ].join(' '),
    );
    if (!terms.every((term) => haystack.includes(term))) continue;
    matchedFocusIds.add(record.focusId);
    tabHits.add(record.tab);
    countsByTab[record.tab] = (countsByTab[record.tab] || 0) + 1;
    totalMatches += 1;
  }

  // 若仅命中了某个标签页自身的标题/简介（未命中具体子项），仍将该标签页标为命中。
  for (const tab of SETTINGS_TABS) {
    if (tab.adminOnly && !isAdmin) continue;
    if (tabHits.has(tab.id)) continue;
    const haystack = normalize(
      [tab.label, tab.labelEn, tab.description, tab.descriptionEn, ...tab.keywords].join(' '),
    );
    if (terms.every((term) => haystack.includes(term))) {
      tabHits.add(tab.id);
      countsByTab[tab.id] = 1;
      totalMatches += 1;
    }
  }

  const matchedTabs = SETTINGS_TABS.map((t) => t.id).filter((id) => tabHits.has(id));
  void trText;
  void locale;
  return {
    active: true,
    matchedFocusIds,
    matchedTabs,
    countsByTab,
    totalMatches,
  };
}
