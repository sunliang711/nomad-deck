import React, { useEffect, useState } from 'react';
import { api, apiUpload } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { workloadScopeType } from '../components/BundleSelection';
import { Button, ErrorAlert, PasswordConfirmModal, Select } from '../components/UI';

type Preview = {
  preview_token?: string;
  items: Array<{ key: string; name: string; kind: string; conflict?: boolean; skip?: boolean; stopped?: boolean }>;
  blocked: string[];
  warnings: string[];
};
type Result = { applied: string[]; skipped: string[]; failed?: string };

type Origin = { id: string; name: string; type: 'nomad' | 'vault' };

// WorkloadMigrationPanel restores one source cluster at a time from a grouped bundle.
export function WorkloadMigrationPanel({ file, passphrase, items, origins }: { file: File; passphrase: string; items: string[]; origins?: Origin[] }) {
  const { tr } = useI18n();
  const [links, setLinks] = useState<Array<{ id: string; name: string }>>([]);
  const [source, setSource] = useState(origins?.length === 1 ? origins[0].id : '');
  const scopeType = origins ? origins.find((origin) => origin.id === source)?.type : workloadScopeType(items);
  const [target, setTarget] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [overwrite, setOverwrite] = useState<string[]>([]);
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState('');
  const fields: Array<[string, string]> = [['integration_id', target], ['passphrase', passphrase]];
  if (origins) fields.push(['source_cluster_id', source]);
  useEffect(() => {
    if (!scopeType) return;
    const controller = new AbortController();
    const options = { signal: controller.signal };
    const request = scopeType === 'integration'
      ? api<{ integrations: Array<{ id: string; name: string }> }>('/api/v1/integrations', options).then((data) => setLinks(data.integrations || []))
      : api<{ clusters: Array<{ id: string; name: string; type: string }> }>('/api/v1/clusters', options).then((data) =>
        setLinks((data.clusters || []).filter((cluster) => cluster.type === scopeType).map((cluster) => ({ ...cluster, id: `${scopeType}:${cluster.id}` }))));
    request.catch((err: Error) => { if (!controller.signal.aborted) setError(err.message); });
    return () => controller.abort();
  }, [scopeType]);

  const inspect = async () => {
    setBusy(true); setPreview(null); setOverwrite([]); setResult(null); setError('');
    try { setPreview(await apiUpload<Preview>('/api/v1/workload-migration/import/preview', fields, file)); }
    catch (err: any) { setError(err.message); }
    finally { setBusy(false); }
  };

  return <section className="space-y-3 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
    <h3 className="font-medium">{tr('从当前迁移包恢复 Job 和 Vault 数据', 'Restore Job and Vault data from this bundle')}</h3>
    <ErrorAlert message={error} onClose={() => setError('')} />
    {origins?.length === 0 && <p>{tr('包内没有工作负载来源。', 'This bundle contains no workload sources.')}</p>}
    {origins && origins.length > 0 && <Select label={tr('包内源集群', 'Bundle source cluster')} value={source} disabled={busy} onChange={(e) => {
      setSource(e.target.value); setTarget(''); setPreview(null); setOverwrite([]); setResult(null); setError('');
      if (e.target.value !== source && origins.find((origin) => origin.id === e.target.value)?.type !== scopeType) setLinks([]);
    }}>
      <option value="">{tr('请选择源集群', 'Select a source cluster')}</option>
      {origins.map((origin) => <option key={origin.id} value={origin.id}>{origin.name} ({origin.type === 'nomad' ? 'Nomad' : 'Vault'})</option>)}
    </Select>}
    {scopeType && <><Select label={scopeType === 'integration' ? tr('目标联动', 'Target integration') : tr('目标集群', 'Target cluster')} value={target} disabled={busy} onChange={(e) => {
      setTarget(e.target.value); setPreview(null); setOverwrite([]); setResult(null);
    }}>
      <option value="">{tr('请选择目标', 'Select a target')}</option>
      {links.map((link) => <option key={link.id} value={link.id}>{link.name}</option>)}
    </Select>
    <Button disabled={busy || !target} loading={busy} onClick={() => void inspect()}>{tr('预检目标资源', 'Preview target resources')}</Button></>}
    {preview && <>
      {preview.blocked.map((message) => <ErrorAlert key={message} message={message} />)}
      {preview.warnings.map((message) => <p key={message}>{message}</p>)}
      <ul className="max-h-64 divide-y overflow-auto">
        {preview.items.map((item) => <li key={item.key} className="flex flex-wrap justify-between gap-2 py-1.5">
          <span className="break-all">{item.kind} · {item.name}{item.stopped ? ` · ${tr('已停止', 'Stopped')}` : ''}</span>
          {item.skip ? <span>{tr('跳过', 'Skip')}</span> : item.conflict ? <label className="flex items-center gap-1.5">
            <input type="checkbox" checked={overwrite.includes(item.key)} onChange={(e) => setOverwrite((previous) =>
              e.target.checked ? [...previous, item.key] : previous.filter((key) => key !== item.key))} />{tr('确认覆盖', 'Confirm overwrite')}
          </label> : <span>{tr('新增', 'Create')}</span>}
        </li>)}
      </ul>
      <Button variant="primary" disabled={!preview.preview_token} onClick={() => setConfirm(true)}>{tr('恢复 Job 和 Vault 数据', 'Restore Job and Vault data')}</Button>
    </>}
    {result && <div role="status">
      <p>{tr('已导入', 'Imported')} {result.applied.length} · {tr('已跳过', 'Skipped')} {result.skipped.length}</p>
      {result.failed && <ErrorAlert message={tr(`导入在 ${result.failed} 处中断，请重新预检后继续。`, `Import stopped at ${result.failed}. Run the preview again to continue.`)} />}
    </div>}
    <PasswordConfirmModal open={confirm} title={tr('验证密码并恢复 Job 和 Vault 数据', 'Verify password and restore Job and Vault data')}
      onClose={() => setConfirm(false)} onConfirm={async (password) => {
        const token = preview?.preview_token;
        if (!token) return;
        setResult(await apiUpload<Result>('/api/v1/workload-migration/import/apply', [...fields,
          ['preview_token', token], ['overwrite', JSON.stringify(overwrite)], ['current_password', password],
        ], file));
        setPreview(null);
      }} />
  </section>;
}
