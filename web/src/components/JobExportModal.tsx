import { useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import { api, apiDownload } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { Button, ErrorAlert, Input, LoadingState, Modal } from './UI';

export type JobExportScope = {
  clusterId: string;
  clusterName: string;
  namespace: string;
};

type ExportableJob = { id: string; namespace: string; name?: string; parent_id?: string };

// Use both fields so identical Job IDs in different namespaces can be selected independently.
function jobKey(job: ExportableJob) {
  return JSON.stringify([job.namespace, job.id]);
}

export function JobExportModal({ scope, onClose }: { scope: JobExportScope; onClose: () => void }) {
  const { tr } = useI18n();
  const { clusterId, clusterName, namespace } = scope;
  const [mode, setMode] = useState<'all' | 'selected'>('all');
  const [jobs, setJobs] = useState<ExportableJob[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState('');
  const [listError, setListError] = useState('');
  const [exportError, setExportError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (mode !== 'selected' || jobs !== null) return;
    const controller = new AbortController();
    setListError('');
    void api<{ jobs: ExportableJob[] }>(`/api/v1/nomad/${clusterId}/jobs?namespace=${encodeURIComponent(namespace)}`, {
      signal: controller.signal,
    })
      .then(({ jobs }) => {
        if (!controller.signal.aborted) setJobs(jobs.filter((job) => !job.parent_id));
      })
      .catch((err) => {
        if (!controller.signal.aborted) setListError(err.message);
      });
    return () => controller.abort();
  }, [clusterId, namespace, mode, jobs]);

  const search = query.trim().toLowerCase();
  const visibleJobs = (jobs || []).filter((job) =>
    [job.id, job.name, job.namespace].some((value) => value?.toLowerCase().includes(search)),
  );
  const canExport = mode === 'all' || selected.size > 0;

  const download = async () => {
    if (busy || !canExport) return;
    setBusy(true);
    setExportError('');
    try {
      const payload = mode === 'all' ? { namespace } : {
        namespace,
        job_refs: (jobs || [])
          .filter((job) => selected.has(jobKey(job)))
          .map((job) => ({ namespace: job.namespace, job_id: job.id })),
      };
      await apiDownload(`/api/v1/nomad/${clusterId}/job-ops/export`, payload, 'nomad-jobs.zip');
      onClose();
    } catch (err: any) {
      setExportError(err.message || tr('导出失败', 'Export failed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      title={tr('导出 HCL', 'Export HCL')}
      onClose={onClose}
      busy={busy}
      footer={
        <div className="flex justify-end gap-2">
          <Button disabled={busy} onClick={onClose}>{tr('取消', 'Cancel')}</Button>
          <Button variant="primary" loading={busy} disabled={!canExport} onClick={() => void download()}>
            {!busy && <Download className="h-4 w-4" />}
            {tr('下载 ZIP', 'Download ZIP')}
          </Button>
        </div>
      }
    >
      <div className="space-y-4 text-sm">
        <p className="text-slate-500 dark:text-slate-400">
          {clusterName} · {namespace === '*' ? tr('全部命名空间', 'All namespaces') : tr(`命名空间 ${namespace}`, `Namespace ${namespace}`)}
        </p>
        <fieldset disabled={busy} className="space-y-3">
          <legend className="mb-2 font-medium">{tr('导出范围', 'Export scope')}</legend>
          <div className="flex flex-wrap gap-2">
            {([
              ['all', tr('全部 Job', 'All jobs')],
              ['selected', tr('选择 Job', 'Select jobs')],
            ] as const).map(([value, label]) => (
              <label key={value} className="flex cursor-pointer items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 has-checked:border-indigo-400 dark:border-slate-700">
                <input type="radio" name="job-export-mode" className="accent-indigo-600" checked={mode === value} onChange={() => {
                  setMode(value);
                  setExportError('');
                }} />
                {label}
              </label>
            ))}
          </div>
          {mode === 'selected' && (listError ? <ErrorAlert message={listError} /> : !jobs ? (
            <LoadingState label={tr('加载 Job 列表…', 'Loading jobs…')} />
          ) : jobs.length === 0 ? (
            <p className="text-slate-500 dark:text-slate-400">{tr('当前范围没有可导出的 Job', 'No exportable jobs in this scope')}</p>
          ) : (
            <div className="space-y-2">
              <Input aria-label={tr('搜索待导出的 Job', 'Search jobs to export')} placeholder={tr('搜索 Job 或命名空间…', 'Search jobs or namespaces…')} value={query} onChange={(e) => setQuery(e.target.value)} />
              <p className="text-xs text-slate-500 dark:text-slate-400" aria-live="polite">{tr(`已选 ${selected.size} 个 Job`, `${selected.size} jobs selected`)}</p>
              {visibleJobs.length === 0 ? (
                <p className="text-slate-500 dark:text-slate-400">{tr('没有匹配的 Job', 'No matching jobs')}</p>
              ) : (
                <div className="max-h-64 overflow-y-auto overscroll-contain rounded-lg border border-slate-200 divide-y divide-slate-200 dark:border-slate-700 dark:divide-slate-700">
                  {visibleJobs.map((job) => {
                    const key = jobKey(job);
                    return (
                      <label key={key} className="flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800/70">
                        <input type="checkbox" className="shrink-0 accent-indigo-600" checked={selected.has(key)} onChange={(e) => {
                          const checked = e.target.checked;
                          setSelected((prev) => {
                            const next = new Set(prev);
                            if (checked) next.add(key);
                            else next.delete(key);
                            return next;
                          });
                          setExportError('');
                        }} />
                        <span className="min-w-0 flex-1 break-all font-mono">{job.id}</span>
                        <span className="max-w-[40%] break-all text-xs text-slate-500 dark:text-slate-400">{job.namespace}</span>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>
          ))}
        </fieldset>
        <ErrorAlert message={exportError} />
      </div>
    </Modal>
  );
}
