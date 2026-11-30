import React, { useEffect, useState } from 'react';
import { api, apiDownload, apiPost, apiUpload } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { useToast } from '../components/Toast';
import { Button, Card, ErrorAlert, Input, PasswordConfirmModal, SecretInput, Select } from '../components/UI';
import { CodeEditor } from '../components/CodeEditor';

const endpoint = '/api/v1/workload-migration';
const optionalRecords = [
  ['admins', '管理员账号', 'Administrator accounts'],
  ['audit_logs', '审计日志', 'Audit logs'],
  ['operation_tasks', '运维任务与步骤日志', 'Operation tasks and step logs'],
  ['cron_job_runs', '定时任务执行历史', 'Scheduled task run history'],
] as const;

type Integration = { id: string; name: string; source_cluster: string; target_cluster: string };
type Item = { key: string; name: string; kind: string; format?: string; status?: string; stopped?: boolean; parent_id?: string; conflict?: boolean; skip?: boolean };
type Source = { review: string; jobs: Item[]; roles: string[]; paths: string[]; warnings: string[] };
type Preview = { preview_token?: string; items: Item[]; blocked: string[]; warnings: string[]; history: Record<string, number> };
type Result = { applied: string[]; skipped: string[]; failed?: string; history_id?: string };
type History = { id: string; created_at: string };
type PasswordAction = { title: string; run: (password: string) => Promise<void> };

export function WorkloadMigrationPanel() {
  const { tr } = useI18n();
  const toast = useToast();
  const [integrations, setIntegrations] = useState<Integration[] | null>(null);
  const [history, setHistory] = useState<History[]>([]);
  const [sourceId, setSourceId] = useState('');
  const [targetId, setTargetId] = useState('');
  const [namespace, setNamespace] = useState('*');
  const [source, setSource] = useState<Source | null>(null);
  const [paths, setPaths] = useState('');
  const [include, setInclude] = useState<string[]>([]);
  const [exportPass, setExportPass] = useState('');
  const [importPass, setImportPass] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [overwrite, setOverwrite] = useState<string[]>([]);
  const [result, setResult] = useState<Result | null>(null);
  const [passwordAction, setPasswordAction] = useState<PasswordAction | null>(null);
  const [busy, setBusy] = useState<'source' | 'target' | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal };
    void Promise.all([
      api<{ integrations: Integration[] }>('/api/v1/integrations', options),
      api<{ archives: History[] }>(`${endpoint}/history`, options),
    ]).then(([links, archives]) => {
      if (!controller.signal.aborted) {
        setIntegrations(links.integrations || []);
        setHistory(archives.archives || []);
      }
    }).catch((err: Error) => { if (!controller.signal.aborted) setError(err.message); });
    return () => controller.abort();
  }, []);

  const resetTarget = () => { setPreview(null); setOverwrite([]); setResult(null); };
  const scope = { integration_id: sourceId, namespace: namespace.trim() || '*' };
  const fields: Array<[string, string]> = [['integration_id', targetId], ['passphrase', importPass]];
  const flip = (values: string[], key: string) => values.includes(key) ? values.filter((value) => value !== key) : [...values, key];
  const options = () => <>
    <option value="" disabled>{tr('请选择 Nomad → Vault 联动', 'Select a Nomad → Vault integration')}</option>
    {integrations?.map((entry) => <option key={entry.id} value={entry.id}>{entry.name} · {entry.source_cluster} → {entry.target_cluster}</option>)}
  </>;

  const sourcePreview = async () => {
    setBusy('source'); setError(''); setSource(null);
    try {
      const report = await apiPost<Source>(`${endpoint}/export/preview`, scope);
      setSource(report);
      setPaths(report.paths.join('\n'));
    } catch (err: any) { setError(err.message); }
    finally { setBusy(null); }
  };

  const targetPreview = async () => {
    if (!file) return;
    setBusy('target'); setError(''); resetTarget();
    try { setPreview(await apiUpload<Preview>(`${endpoint}/import/preview`, fields, file)); }
    catch (err: any) { setError(err.message); }
    finally { setBusy(null); }
  };

  return <div className="space-y-5">
    <ErrorAlert message={error} onClose={() => setError('')} />
    {integrations?.length === 0 && <p className="text-sm text-amber-700 dark:text-amber-300">{tr('请先在「联动」中配置 Nomad → Vault 联动，再导出或导入工作负载。', 'Configure a Nomad → Vault integration before exporting or importing workloads.')}</p>}
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
      <Card title={tr('导出工作负载', 'Export workloads')}>
        <div className="space-y-4 text-sm">
          <p className="text-slate-500 dark:text-slate-400">{tr('导出 Nomad Job 当前定义、选定的 Vault KV v2 当前值，以及 Vault JWT Role 和关联 Policy。', 'Export current Nomad Job definitions, selected current Vault KV v2 values, Vault JWT roles, and their policies.')}</p>
          <Select label={tr('源联动', 'Source integration')} value={sourceId} disabled={!!busy} onChange={(e) => { setSourceId(e.target.value); setSource(null); setPaths(''); }}>{options()}</Select>
          <Input label={tr('命名空间（* 为全部）', 'Namespace (* for all)')} value={namespace} disabled={!!busy} onChange={(e) => { setNamespace(e.target.value); setSource(null); setPaths(''); }} />
          <Button disabled={!sourceId || !!busy} loading={busy === 'source'} onClick={() => void sourcePreview()}>{tr('检查导出范围', 'Review export scope')}</Button>
          {source && <>
            <details className="rounded border border-slate-200 p-3 dark:border-slate-700">
              <summary className="cursor-pointer">{source.jobs.length} Job · {source.roles.length} Vault Role</summary>
              <ul className="mt-2 max-h-48 space-y-1 overflow-auto font-mono text-xs">
                {source.jobs.map((job) => <li key={job.name}>{job.name} · {job.format?.toUpperCase()} · {job.status}{job.parent_id ? ` · ${tr('父 Job', 'Parent Job')} ${job.parent_id}` : ''}</li>)}
                {source.roles.map((role) => <li key={`role:${role}`}>Vault Role · {role}</li>)}
              </ul>
            </details>
            {source.warnings.map((warning) => <p key={warning} className="text-amber-700 dark:text-amber-300">{warning}</p>)}
            <div className="space-y-1">
              <label htmlFor="workload-kv-paths" className="font-medium">{tr('Vault KV 路径（每行一个 mount/path）', 'Vault KV paths (one mount/path per line)')}</label>
              <CodeEditor value={paths} onChange={setPaths} height="112px" label={tr('Vault KV 路径', 'Vault KV paths')} textarea={{ id: 'workload-kv-paths', rows: 4, spellCheck: false }} />
            </div>
            <fieldset className="space-y-2">
              <legend className="mb-1 font-medium">{tr('可选数据', 'Optional data')}</legend>
              {optionalRecords.map(([key, zh, en]) => <label key={key} className="flex items-center gap-2">
                <input type="checkbox" checked={include.includes(key)} onChange={() => setInclude((previous) => flip(previous, key))} />{tr(zh, en)}
              </label>)}
            </fieldset>
            <SecretInput label={tr('迁移口令（可选，至少 6 位）', 'Migration passphrase (optional, at least 6 characters)')} value={exportPass} onChangeValue={setExportPass} />
            {!exportPass && <p className="text-xs text-amber-700 dark:text-amber-300">{tr('留空会导出明文迁移包，持有文件的人可以读取包内的 Secret 和其他数据。', 'Leaving this blank exports a plaintext bundle. Anyone with the file can read the Secrets and other contents.')}</p>}
            <Button variant="primary" disabled={!!busy || !!exportPass && exportPass.length < 6} onClick={() => setPasswordAction({
              title: tr('验证密码并导出工作负载', 'Verify password and export workloads'),
              run: async (currentPassword) => {
                await apiDownload(`${endpoint}/export`, { ...scope, current_password: currentPassword, review: source.review, paths: paths.split(/\r?\n/).map((path) => path.trim()).filter(Boolean), include, passphrase: exportPass });
                toast.success(tr('工作负载迁移包已导出', 'Workload bundle exported'));
              },
            })}>{tr('下载迁移包', 'Download bundle')}</Button>
          </>}
        </div>
      </Card>
      <Card title={tr('导入工作负载', 'Import workloads')}>
        <div className="space-y-4 text-sm">
          <Select label={tr('目标联动', 'Target integration')} value={targetId} disabled={!!busy} onChange={(e) => { setTargetId(e.target.value); resetTarget(); }}>{options()}</Select>
          <Input label={tr('工作负载迁移包', 'Workload bundle')} type="file" accept=".ndworkload" disabled={!!busy} onChange={(e) => { setFile(e.target.files?.[0] || null); resetTarget(); }} />
          <SecretInput label={tr('迁移口令（明文包留空）', 'Migration passphrase (blank for plaintext bundles)')} value={importPass} onChangeValue={(value) => { setImportPass(value); resetTarget(); }} disabled={!!busy} />
          <Button disabled={!targetId || !file || !!busy} loading={busy === 'target'} onClick={() => void targetPreview()}>{tr('导入预检', 'Preview import')}</Button>
          {preview && <>
            {preview.blocked.map((message) => <ErrorAlert key={message} message={message} />)}
            {preview.warnings.map((warning) => <p key={warning} className="text-amber-700 dark:text-amber-300">{warning}</p>)}
            <ul className="max-h-72 divide-y divide-slate-200 overflow-auto rounded border border-slate-200 dark:divide-slate-700 dark:border-slate-700">
              {preview.items.map((item) => <li key={item.key} className="flex flex-wrap items-center justify-between gap-2 p-2">
                <span className="break-all font-mono text-xs">{item.kind} · {item.name}{item.stopped ? ` · ${tr('已停止', 'Stopped')}` : ''}</span>
                {item.skip ? <span className="text-xs text-slate-500">{item.parent_id ? tr('派生子 Job · 由父 Job 调度', 'Derived Job · scheduled by parent') : tr('保留目标账号', 'Keep target account')}</span>
                  : item.conflict ? <label className="flex items-center gap-2 text-xs text-amber-700 dark:text-amber-300">
                    <input type="checkbox" checked={overwrite.includes(item.key)} onChange={() => setOverwrite((previous) => flip(previous, item.key))} />{tr('确认覆盖', 'Confirm overwrite')}
                  </label> : <span className="text-xs text-slate-500">{tr('新增', 'Create')}</span>}
              </li>)}
            </ul>
            {optionalRecords.filter(([key]) => key in preview.history).map(([key, zh, en]) => <p key={key} className="text-xs text-slate-500">{tr(zh, en)} · {preview.history[key]}</p>)}
            <Button variant="primary" disabled={!preview.preview_token} onClick={() => setPasswordAction({
              title: tr('验证密码并导入工作负载', 'Verify password and import workloads'),
              run: async (password) => {
                if (!file || !preview.preview_token) return;
                const imported = await apiUpload<Result>(`${endpoint}/import/apply`, [...fields,
                  ['preview_token', preview.preview_token], ['overwrite', JSON.stringify(overwrite)], ['current_password', password],
                ], file);
                setResult(imported); setPreview(null); setOverwrite([]);
                if (imported.history_id) setHistory((previous) => [{ id: imported.history_id!, created_at: new Date().toISOString() }, ...previous]);
              },
            })}>{tr('执行导入', 'Apply import')}</Button>
          </>}
          {result && <div role="status" className="space-y-2">
            <p>{tr('已导入', 'Imported')} {result.applied.length} · {tr('已跳过', 'Skipped')} {result.skipped.length}</p>
            {result.failed && <ErrorAlert message={tr(`导入在 ${result.failed} 处中断。已完成的写入保留，请重新预检后继续。`, `Import stopped at ${result.failed}. Completed writes were retained. Run preview again to continue.`)} />}
          </div>}
        </div>
      </Card>
    </div>
    {history.length > 0 && <Card title={tr('导入的历史归档', 'Imported history archives')}>
      <ul className="space-y-2 text-sm">
        {history.map((archive) => <li key={archive.id} className="flex items-center justify-between gap-2">
          <span>{new Date(archive.created_at).toLocaleString()}</span>
          <Button size="sm" onClick={() => setPasswordAction({
            title: tr('验证密码并下载历史归档', 'Verify password and download history'),
            run: (password) => apiDownload(`${endpoint}/history/${encodeURIComponent(archive.id)}/download`, { current_password: password }),
          })}>{tr('下载历史', 'Download history')}</Button>
        </li>)}
      </ul>
    </Card>}
    <PasswordConfirmModal open={!!passwordAction} title={passwordAction?.title || ''} onClose={() => setPasswordAction(null)} onConfirm={async (password) => { await passwordAction?.run(password); }} />
  </div>;
}
