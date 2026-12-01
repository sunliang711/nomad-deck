import { useEffect, useState } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import { api } from '../lib/api';
import {
  applyScopeDraft,
  hasMissingWorkloadSource,
  legacySelection,
  toggleBundleItem,
  workloadScopeField,
  workloadScopeType,
  type BundleSelection,
} from '../lib/bundleSelection';
import { useI18n } from '../lib/i18n';
import { CodeEditor } from './CodeEditor';
import { Badge, Button, Input, Modal, Select } from './UI';

export { legacySelection, workloadScopeType, type BundleSelection };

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

export function BundleSelectionFields({ value, onChange }: { value: BundleSelection; onChange: (value: BundleSelection) => void }) {
  const { tr } = useI18n();
  const [modalOpen, setModalOpen] = useState(false);
  const [integrations, setIntegrations] = useState<Array<{ id: string; name: string }>>([]);
  const [clusters, setClusters] = useState<Array<{ id: string; name: string; type: string }>>([]);
  const [loadError, setLoadError] = useState('');

  const [draftSourceId, setDraftSourceId] = useState('');
  const [draftNamespace, setDraftNamespace] = useState('*');
  const [draftPathText, setDraftPathText] = useState('');

  const scopeType = workloadScopeType(value.items);
  const scopeField = workloadScopeField(scopeType);
  const sourceOptions = scopeType === 'integration' ? integrations : clusters.filter((cluster) => cluster.type === scopeType);
  const currentSourceId = scopeField ? value[scopeField] || '' : '';
  const currentSourceName = sourceOptions.find((source) => source.id === currentSourceId)?.name || currentSourceId;
  const missingSource = hasMissingWorkloadSource(value);
  const needsNamespace = value.items.includes('nomad_jobs') || value.items.includes('vault_jwt_roles');
  const needsKVPaths = value.items.includes('vault_kv');

  useEffect(() => {
    if (!scopeType) {
      setModalOpen(false);
      return;
    }
    const controller = new AbortController();
    const requestOptions = { signal: controller.signal };
    setLoadError('');
    const request =
      scopeType === 'integration'
        ? api<{ integrations: Array<{ id: string; name: string }> }>('/api/v1/integrations', requestOptions).then((data) =>
            setIntegrations(data.integrations || []),
          )
        : api<{ clusters: Array<{ id: string; name: string; type: string }> }>('/api/v1/clusters', requestOptions).then((data) =>
            setClusters(data.clusters || []),
          );
    request.catch((err: Error) => {
      if (!controller.signal.aborted) setLoadError(err.message);
    });
    return () => controller.abort();
  }, [scopeType]);

  const openScopeModal = () => {
    setDraftSourceId(currentSourceId);
    setDraftNamespace(value.namespace ?? '*');
    setDraftPathText((value.paths || []).join('\n'));
    setModalOpen(true);
  };

  const saveScopeModal = () => {
    onChange(
      applyScopeDraft(value, {
        sourceId: draftSourceId,
        namespace: draftNamespace,
        pathText: draftPathText,
      }),
    );
    setModalOpen(false);
  };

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

      {scopeType && (
        <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-slate-200/80 bg-slate-50/70 px-3 py-2.5 text-xs dark:border-slate-800 dark:bg-slate-950/50">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            {missingSource ? (
              <Badge tone="amber">{tr('尚未配置数据来源', 'Data source not set')}</Badge>
            ) : (
              <Badge tone="blue">
                {scopeType === 'integration' ? tr('联动：', 'Integration: ') : tr('集群：', 'Cluster: ')}
                {currentSourceName}
              </Badge>
            )}
            {needsNamespace && (
              <span className="text-slate-600 dark:text-slate-300 font-mono">
                {tr('命名空间：', 'NS: ')}
                {value.namespace || '*'}
              </span>
            )}
            {needsKVPaths && (
              <span className="text-slate-600 dark:text-slate-300">
                {tr(`KV 路径：${(value.paths || []).length} 条`, `KV paths: ${(value.paths || []).length}`)}
              </span>
            )}
          </div>
          <Button type="button" size="sm" variant={missingSource ? 'primary' : 'secondary'} onClick={openScopeModal}>
            <SlidersHorizontal className="h-3.5 w-3.5" />
            <span>{tr('配置数据来源', 'Configure data source')}</span>
          </Button>
        </div>
      )}

      <Modal
        open={modalOpen && Boolean(scopeType)}
        title={tr('配置数据来源与范围', 'Configure Data Source & Scope')}
        onClose={() => setModalOpen(false)}
        backdropClassName="!z-[60]"
        footer={
          <div className="flex items-center justify-end gap-2">
            <Button type="button" onClick={() => setModalOpen(false)}>
              {tr('取消', 'Cancel')}
            </Button>
            <Button type="button" variant="primary" onClick={saveScopeModal}>
              {tr('确定', 'Confirm')}
            </Button>
          </div>
        }
      >
        <div className="space-y-4 text-xs">
          {loadError && (
            <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200">
              {loadError}
            </p>
          )}
          <Select
            label={scopeType === 'integration' ? tr('源 Nomad → Vault 联动', 'Source Nomad → Vault integration') : tr('源集群', 'Source cluster')}
            value={draftSourceId}
            onChange={(e) => setDraftSourceId(e.target.value)}
          >
            <option value="">{tr('请选择数据来源', 'Select a source')}</option>
            {sourceOptions.map((source) => (
              <option key={source.id} value={source.id}>
                {source.name}
              </option>
            ))}
          </Select>
          {needsNamespace && (
            <Input
              label={tr('命名空间（* 为全部）', 'Namespace (* for all)')}
              value={draftNamespace}
              onChange={(e) => setDraftNamespace(e.target.value)}
            />
          )}
          {needsKVPaths && (
            <div className="space-y-1">
              <p className="font-medium text-slate-700 dark:text-slate-300">
                {tr('Vault KV v2 路径（每行一个 mount/path）', 'Vault KV v2 paths (one mount/path per line)')}
              </p>
              <CodeEditor
                value={draftPathText}
                onChange={setDraftPathText}
                height="135px"
                label={tr('Vault KV v2 路径', 'Vault KV v2 paths')}
                textarea={{ rows: 5, spellCheck: false }}
              />
            </div>
          )}
        </div>
      </Modal>
    </fieldset>
  );
}
