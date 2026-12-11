import { defaultBundleSelection, legacySelection, toggleBundleItem, workloadScopeType, type BundleSelection } from '../lib/bundleSelection';
import { useI18n } from '../lib/i18n';

export { defaultBundleSelection, legacySelection, workloadScopeType, type BundleSelection };

const options = [
  ['nomad_jobs', 'Nomad Job 当前定义', 'Current Nomad Job definitions'],
  ['vault_kv', 'Vault KV v2 当前值', 'Current Vault KV v2 values'],
  ['consul_kv', 'Consul KV 当前值', 'Current Consul KV values'],
  ['vault_jwt_roles', 'Vault JWT Role 和关联 Policy', 'Vault JWT roles and policies'],
  ['safekeep_config', 'SafeKeep 灾备配置', 'SafeKeep DR settings'],
  ['smtp_config', 'SMTP 邮件与通知配置', 'SMTP email & notification settings'],
  ['system_settings', '系统配置', 'System settings'],
  ['infrastructure', '基础设施、SSH 密钥、集群与联动配置', 'Infrastructure, SSH keys, clusters and integrations'],
  ['job_templates', 'Job 模板', 'Job templates'],
  ['job_revisions', 'Job 版本记录', 'Job revisions'],
  ['cron_jobs', '定时任务配置', 'Scheduled task configuration'],
  ['admins', '管理员账号', 'Administrator accounts'],
  ['audit_logs', '审计日志', 'Audit logs'],
  ['operation_tasks', '运维任务与步骤日志', 'Operation tasks and step logs'],
  ['cron_job_runs', '定时任务执行历史', 'Scheduled task run history'],
] as const;

// BundleSelectionFields lets both export entry points select data categories.
export function BundleSelectionFields({ value, onChange }: { value: BundleSelection; onChange: (value: BundleSelection) => void }) {
  const { tr } = useI18n();
  const includesWorkloads = Boolean(workloadScopeType(value.items));
  return (
    <fieldset className="space-y-3">
      <legend className="font-medium">{tr('导出数据（至少选一项）', 'Data to include (select at least one)')}</legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {options.map(([id, zh, en]) => (
          <label key={id} className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={value.items.includes(id)}
              onChange={(e) => onChange(toggleBundleItem(value, id, e.target.checked))}
            />
            <span>{tr(zh, en)}</span>
          </label>
        ))}
      </div>
      {includesWorkloads && (
        <p className="text-slate-600 dark:text-slate-300">
          {tr('所选工作负载将从所有已管理的集群导出，覆盖全部命名空间、KV v2 路径和 JWT Role。', 'Selected workload data is exported from all managed clusters, covering all namespaces, KV v2 paths, and JWT roles.')}
        </p>
      )}
    </fieldset>
  );
}
