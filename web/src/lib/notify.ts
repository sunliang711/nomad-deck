export type NotifyMode = 'off' | 'failure' | 'always';
export type TLSMode = 'none' | 'starttls' | 'tls';

export interface NotifyRules {
  backup_control_plane: NotifyMode;
  backup_raft_snapshot: NotifyMode;
  migration_ops: boolean;
  cron_health_alert: boolean;
  job_health_alert: boolean;
  cert_expiry_alert: boolean;
  disk_space_alert: boolean;
  cron_firewall_sync: NotifyMode;
  cron_vault_ops: NotifyMode;
  system_proxy_check: boolean;
  ops_task: NotifyMode;
  destructive_action: boolean;
  secret_access: boolean;
  admin_security: boolean;
  self_update: boolean;
}

export interface SMTPConfigState {
  enabled: boolean;
  host: string;
  port: number;
  tls_mode: TLSMode;
  username: string;
  password: string;
  password_set: boolean;
  clear_password: boolean;
  from: string;
  to_text: string;
  subject_prefix: string;
  skip_tls_verify: boolean;
  rules: NotifyRules;
}

export function defaultNotifyRules(): NotifyRules {
  return {
    backup_control_plane: 'failure',
    backup_raft_snapshot: 'failure',
    migration_ops: true,
    cron_health_alert: true,
    job_health_alert: true,
    cert_expiry_alert: true,
    disk_space_alert: true,
    cron_firewall_sync: 'failure',
    cron_vault_ops: 'failure',
    system_proxy_check: true,
    ops_task: 'failure',
    destructive_action: true,
    secret_access: false,
    admin_security: true,
    self_update: true,
  };
}

export function defaultSMTPConfigState(): SMTPConfigState {
  return {
    enabled: false,
    host: '',
    port: 587,
    tls_mode: 'starttls',
    username: '',
    password: '',
    password_set: false,
    clear_password: false,
    from: '',
    to_text: '',
    subject_prefix: '[NomadDeck]',
    skip_tls_verify: false,
    rules: defaultNotifyRules(),
  };
}

export function hydrateSMTPConfigState(raw: any): SMTPConfigState {
  const def = defaultSMTPConfigState();
  const s = raw || {};
  const toList = Array.isArray(s.to) ? s.to.map((v: any) => String(v || '').trim()).filter(Boolean) : [];
  return {
    enabled: Boolean(s.enabled),
    host: String(s.host || ''),
    port: Number(s.port) > 0 ? Number(s.port) : 587,
    tls_mode: (s.tls_mode === 'none' || s.tls_mode === 'tls' ? s.tls_mode : 'starttls') as TLSMode,
    username: String(s.username || ''),
    password: '',
    password_set: Boolean(s.password_set),
    clear_password: false,
    from: String(s.from || ''),
    to_text: toList.join(', '),
    subject_prefix: s.subject_prefix !== undefined ? String(s.subject_prefix) : def.subject_prefix,
    skip_tls_verify: Boolean(s.skip_tls_verify),
    rules: {
      ...def.rules,
      ...(s.rules || {}),
      system_proxy_check:
        typeof s.rules?.system_proxy_check === 'boolean'
          ? s.rules.system_proxy_check
          : typeof s.rules?.system_proxy_check === 'string'
            ? s.rules.system_proxy_check.trim().toLowerCase() !== 'off'
            : def.rules.system_proxy_check,
    },
  };
}

export function parseRecipients(raw: string): string[] {
  const parts = String(raw || '')
    .split(/[\n,;，；]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of parts) {
    const key = item.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

export function buildSMTPPayload(state: SMTPConfigState, forceEnabled?: boolean): Record<string, any> {
  const payload: Record<string, any> = {
    enabled: forceEnabled !== undefined ? forceEnabled : Boolean(state.enabled),
    host: state.host.trim(),
    port: Number(state.port) || 587,
    tls_mode: state.tls_mode,
    username: state.username.trim(),
    from: state.from.trim(),
    to: parseRecipients(state.to_text),
    subject_prefix: state.subject_prefix.trim(),
    skip_tls_verify: Boolean(state.skip_tls_verify),
    clear_password: Boolean(state.clear_password),
    rules: { ...state.rules },
  };
  if (state.password && !state.clear_password) {
    payload.password = state.password;
  }
  return payload;
}

export function buildSMTPSnap(state: SMTPConfigState): string {
  return JSON.stringify({
    enabled: Boolean(state.enabled),
    host: state.host.trim(),
    port: Number(state.port) || 587,
    tls_mode: state.tls_mode,
    username: state.username.trim(),
    password: state.password || '',
    clear_password: Boolean(state.clear_password),
    from: state.from.trim(),
    to: parseRecipients(state.to_text),
    subject_prefix: state.subject_prefix.trim(),
    skip_tls_verify: Boolean(state.skip_tls_verify),
    rules: state.rules,
  });
}

export function validateSMTPForm(state: SMTPConfigState, requireServerFields: boolean, isEn: boolean): string {
  if (!requireServerFields) return '';
  if (!state.host.trim()) {
    return isEn ? 'Please enter SMTP server host.' : '请填写 SMTP 服务器地址。';
  }
  const port = Number(state.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return isEn ? 'SMTP port must be between 1 and 65535.' : 'SMTP 端口必须在 1 到 65535 之间。';
  }
  if (!state.from.trim() || !state.from.includes('@')) {
    return isEn ? 'Please enter a valid From email address.' : '请填写有效的发件人邮箱地址。';
  }
  const rcpts = parseRecipients(state.to_text);
  if (rcpts.length === 0) {
    return isEn ? 'Please enter at least one recipient email.' : '请填写至少一个收件人邮箱。';
  }
  for (const r of rcpts) {
    if (!r.includes('@')) {
      return isEn ? `Invalid recipient email: ${r}` : `收件人邮箱格式无效：${r}`;
    }
  }
  return '';
}

export function tlsPortHint(tlsMode: TLSMode, port: number): 'tls_on_587' | 'starttls_on_465' | '' {
  if (tlsMode === 'tls' && port === 587) return 'tls_on_587';
  if (tlsMode === 'starttls' && port === 465) return 'starttls_on_465';
  return '';
}

export type RuleItemMeta = {
  key: keyof NotifyRules;
  kind: 'mode' | 'bool';
  labelZh: string;
  labelEn: string;
  descZh: string;
  descEn: string;
};

export type RuleGroupMeta = {
  id: string;
  titleZh: string;
  titleEn: string;
  items: RuleItemMeta[];
};

export const SMTP_RULE_GROUPS: RuleGroupMeta[] = [
  {
    id: 'backup',
    titleZh: '备份与环境迁移',
    titleEn: 'Backups & Migration',
    items: [
      {
        key: 'backup_control_plane',
        kind: 'mode',
        labelZh: '控制面灾备 / SafeKeep 备份',
        labelEn: 'Control-Plane / SafeKeep Backup',
        descZh: '定时或手动触发控制面 .ndbundle 灾备打包与 SafeKeep 上传校验结果',
        descEn: 'Scheduled or manual control-plane .ndbundle backup and SafeKeep upload verification',
      },
      {
        key: 'backup_raft_snapshot',
        kind: 'mode',
        labelZh: 'Raft 快照定时备份与异地归档',
        labelEn: 'Scheduled Raft Snapshot & Offsite',
        descZh: 'Nomad / Vault 定时 Raft 快照生成与 SafeKeep 异地快照归档结果',
        descEn: 'Scheduled Nomad / Vault Raft snapshots and SafeKeep offsite uploads',
      },
      {
        key: 'migration_ops',
        kind: 'bool',
        labelZh: '环境迁移与控制面激活',
        labelEn: 'Environment Migration & Activation',
        descZh: '导出/导入环境迁移包、工作负载迁移包或激活控制面时发送通知',
        descEn: 'Send alert on bundle/workload migration export/import and control-plane activation',
      },
    ],
  },
  {
    id: 'cron',
    titleZh: '定时巡检与运维',
    titleEn: 'Scheduled Checks & Maintenance',
    items: [
      {
        key: 'cron_health_alert',
        kind: 'bool',
        labelZh: '集群健康巡检异常与定时任务失败',
        labelEn: 'Cluster Health & Cron Failures',
        descZh: '定时巡检发现主机离线、集群非健康或定时任务失败时通知；默认仅首次异常与恢复时发信，可在定时任务中调整持续提醒频率',
        descEn: 'Alert when nodes go offline, clusters become unhealthy, or cron jobs fail; defaults to alert-once + recovery (reminder cadence configurable on Cron Jobs)',
      },
      {
        key: 'job_health_alert',
        kind: 'bool',
        labelZh: 'Job 中心健康巡检告警',
        labelEn: 'Job Center Health Alerts',
        descZh: '定时巡检发现 Nomad Job 异常时发送告警与恢复通知；默认仅首次与恢复时发信，可在定时任务中调整持续提醒频率',
        descEn: 'Alert and notify recovery when Nomad jobs become unhealthy; defaults to alert-once + recovery (reminder cadence configurable on Cron Jobs)',
      },
      {
        key: 'cert_expiry_alert',
        kind: 'bool',
        labelZh: '集群与节点证书临期预警',
        labelEn: 'Certificate Expiry Alerts',
        descZh: '证书临期巡检发现 CA、客户端或节点证书剩余有效期低于告警阈值时发送预警与恢复通知',
        descEn: 'Alert and notify recovery when CA, client, or node certificates cross the expiry threshold',
      },
      {
        key: 'disk_space_alert',
        kind: 'bool',
        labelZh: '主机磁盘空间不足预警',
        labelEn: 'Host Disk Space Alerts',
        descZh: '定时巡检发现任意物理磁盘挂载分区使用率达到告警阈值（系统设置中可调）时发送预警与恢复通知（内置冷却防刷屏）',
        descEn: 'Alert and notify recovery when any physical host mount reaches the configured disk usage threshold (with cooldown)',
      },
      {
        key: 'system_proxy_check',
        kind: 'bool',
        labelZh: '系统代理定时连通性巡检',
        labelEn: 'System Proxy Health Check',
        descZh: '定时检测系统下载代理连通状态，异常时发送告警并在恢复正常后发送恢复通知（默认异常加速至每 2 分钟）',
        descEn: 'Alert when scheduled system proxy connectivity checks fail and notify on recovery (defaults to 2m abnormal polling)',
      },
      {
        key: 'cron_firewall_sync',
        kind: 'mode',
        labelZh: '主机防火墙域名同步',
        labelEn: 'Host Firewall Domain Sync',
        descZh: '定时解析域名白名单并同步各主机防火墙规则的执行结果；「异常与恢复」会在失败与首次恢复时通知',
        descEn: 'Outcome of scheduled dynamic-DNS resolution and host firewall sync; "Failure & Recovery" notifies on failure and recovery',
      },
      {
        key: 'cron_vault_ops',
        kind: 'mode',
        labelZh: 'Vault Token 续租与自动解封巡检',
        labelEn: 'Vault Token Renew & Auto-Unseal',
        descZh: 'Vault 运维 Token 续租结果与自动解封巡检；「异常与恢复」会在失败与首次恢复时通知',
        descEn: 'Outcome of Vault token renewal and auto-unseal checks; "Failure & Recovery" notifies on failure and recovery',
      },
    ],
  },
  {
    id: 'ops',
    titleZh: '异步运维任务',
    titleEn: 'Operation Tasks',
    items: [
      {
        key: 'ops_task',
        kind: 'mode',
        labelZh: '集群与节点异步运维任务',
        labelEn: 'Cluster & Node Operation Tasks',
        descZh: '集群部署、滚动升级、扩缩容、证书续期、CA 轮换、Docker 安装/配置变更等长任务完成结果',
        descEn: 'Completion status for cluster deploy/upgrade/scale, cert/CA rotation, and Docker tasks',
      },
    ],
  },
  {
    id: 'security',
    titleZh: '安全与敏感操作',
    titleEn: 'Security & Sensitive Operations',
    items: [
      {
        key: 'destructive_action',
        kind: 'bool',
        labelZh: '高危删除与销毁操作',
        labelEn: 'Destructive & Delete Operations',
        descZh: '删除或卸载集群、删除主机节点、删除 SSH 密钥、删除集群联动或清除 Nomad Job 时通知',
        descEn: 'Alert on cluster/node/SSH key/integration deletion, uninstall, snapshot delete, or job purge',
      },
      {
        key: 'admin_security',
        kind: 'bool',
        labelZh: '管理员账号与主密钥安全事件',
        labelEn: 'Admin Accounts & Master Key Security',
        descZh: '修改登录密码、新增/停用账号、变更角色、重置密码或轮换数据库主密钥时通知',
        descEn: 'Alert on password changes, admin account updates, role changes, or master key rotation',
      },
      {
        key: 'self_update',
        kind: 'bool',
        labelZh: '控制面版本检查与自更新',
        labelEn: 'Control-Plane Self-Update',
        descZh: '检测到控制面新版本，或发起控制面自更新、完成确认与版本回退时通知',
        descEn: 'Alert when new releases are found or self-update / rollback runs',
      },
      {
        key: 'secret_access',
        kind: 'bool',
        labelZh: '查看敏感凭据与密钥',
        labelEn: 'Secret & Credential Reveals',
        descZh: '在界面查看 Vault 根密钥、Nomad Token、SafeKeep 密钥、代理或 SMTP 密码时通知',
        descEn: 'Alert when an admin reveals Vault, Nomad, backup, proxy, or SMTP secrets',
      },
    ],
  },
];
