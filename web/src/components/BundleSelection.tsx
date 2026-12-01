import React, { useEffect, useId, useState } from 'react';
import { api } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { CodeEditor } from './CodeEditor';
import { Button, Input, Select } from './UI';

export type BundleSelection = { items: string[]; integration_id?: string; nomad_cluster_id?: string; vault_cluster_id?: string; namespace?: string; paths?: string[] };

const options = [
  ['nomad_jobs', 'Nomad Job 当前定义', 'Current Nomad Job definitions'],
  ['vault_kv', 'Vault KV v2 当前值', 'Current Vault KV v2 values'],
  ['vault_jwt_roles', 'Vault JWT Role 和关联 Policy', 'Vault JWT roles and policies'],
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

export const legacySelection = (history: string[] = []): BundleSelection => ({
  items: ['system_settings', 'infrastructure', 'job_templates', 'cron_jobs', 'admins', ...history],
});

export function workloadScopeType(items: string[]) {
  const hasJobs = items.includes('nomad_jobs');
  const hasKV = items.includes('vault_kv');
  if (items.includes('vault_jwt_roles') || (hasJobs && hasKV)) return 'integration';
  if (hasJobs) return 'nomad';
  if (hasKV) return 'vault';
  return '';
}

export function BundleSelectionFields({ value, onChange }: { value: BundleSelection; onChange: (value: BundleSelection) => void }) {
  const { tr } = useI18n();
  const scopeId = useId();
  const [scopeOpen, setScopeOpen] = useState(true);
  const [integrations, setIntegrations] = useState<Array<{ id: string; name: string }>>([]);
  const [clusters, setClusters] = useState<Array<{ id: string; name: string; type: string }>>([]);
  const [loadError, setLoadError] = useState('');
  const [pathText, setPathText] = useState((value.paths || []).join('\n'));
  const scopeType = workloadScopeType(value.items);
  const scopeField = scopeType === 'nomad' ? 'nomad_cluster_id' : scopeType === 'vault' ? 'vault_cluster_id' : 'integration_id';
  const sourceOptions = scopeType === 'integration' ? integrations : clusters.filter((cluster) => cluster.type === scopeType);
  useEffect(() => {
    if (!scopeType) return;
    const controller = new AbortController();
    const options = { signal: controller.signal };
    const request = scopeType === 'integration'
      ? api<{ integrations: Array<{ id: string; name: string }> }>('/api/v1/integrations', options).then((data) => setIntegrations(data.integrations || []))
      : api<{ clusters: Array<{ id: string; name: string; type: string }> }>('/api/v1/clusters', options).then((data) => setClusters(data.clusters || []));
    request.catch((err: Error) => { if (!controller.signal.aborted) setLoadError(err.message); });
    return () => controller.abort();
  }, [scopeType]);

  return <fieldset className="space-y-3">
    <legend className="font-medium">{tr('导出数据（至少选一项）', 'Data to include (select at least one)')}</legend>
    <div className="grid gap-2 sm:grid-cols-2">
      {options.map(([id, zh, en]) => <label key={id} className="flex items-center gap-2">
        <input type="checkbox" checked={value.items.includes(id)} onChange={(e) => {
          const items = e.target.checked ? [...value.items, id] : value.items.filter((item) => item !== id);
          const nextScopeType = workloadScopeType(items);
          // Collapse the source fields for local options without clearing the selected source.
          if (!workloadScopeType([id])) setScopeOpen(false);
          else if (e.target.checked || nextScopeType !== scopeType) setScopeOpen(true);
          onChange(nextScopeType === scopeType ? { ...value, items }
            : { ...value, items, integration_id: '', nomad_cluster_id: '', vault_cluster_id: '' });
        }} />{tr(zh, en)}
      </label>)}
    </div>
    {scopeType && <Button size="sm" aria-expanded={scopeOpen} aria-controls={scopeId} onClick={() => setScopeOpen(!scopeOpen)}>
      {scopeOpen ? tr('收起数据来源', 'Hide data source') : tr('配置数据来源', 'Configure data source')}
    </Button>}
    {scopeType && <div id={scopeId} hidden={!scopeOpen} className="space-y-3">
      {loadError && <p role="alert">{loadError}</p>}
      <Select label={scopeType === 'integration' ? tr('源 Nomad → Vault 联动', 'Source Nomad → Vault integration')
        : tr('源集群', 'Source cluster')} value={value[scopeField] || ''}
        onChange={(e) => onChange({ ...value, integration_id: '', nomad_cluster_id: '', vault_cluster_id: '', [scopeField]: e.target.value })}>
        <option value="">{tr('请选择数据来源', 'Select a source')}</option>
        {sourceOptions.map((source) => <option key={source.id} value={source.id}>{source.name}</option>)}
      </Select>
      {(value.items.includes('nomad_jobs') || value.items.includes('vault_jwt_roles')) && <Input
        label={tr('命名空间（* 为全部）', 'Namespace (* for all)')} value={value.namespace ?? '*'}
        onChange={(e) => onChange({ ...value, namespace: e.target.value })} />}
      {value.items.includes('vault_kv') && <div className="space-y-1">
        <p>{tr('Vault KV v2 路径（每行一个 mount/path）', 'Vault KV v2 paths (one mount/path per line)')}</p>
        <CodeEditor value={pathText} onChange={(text) => {
          setPathText(text);
          onChange({ ...value, paths: text.split(/\r?\n/).map((path) => path.trim()).filter(Boolean) });
        }} height="105px" label={tr('Vault KV v2 路径', 'Vault KV v2 paths')} textarea={{ rows: 4, spellCheck: false }} />
      </div>}
    </div>}
  </fieldset>;
}
