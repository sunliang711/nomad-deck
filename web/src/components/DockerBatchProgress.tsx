import { useEffect, useRef, useState } from 'react';
import { apiPost } from '../lib/api';
import { dockerBatchCounts, type DockerBatchItem } from '../lib/dockerBatch';
import { useOpsDrawer } from '../lib/opsDrawer';
import { useI18n } from '../lib/i18n';
import { Button, Card, ErrorAlert, StatusBadge } from './UI';
import { getOperation } from '../api/operations.ts';

export interface DockerBatch { items: DockerBatchItem[]; version?: string }

export function DockerBatchProgress({ batch, onChange, onClose, onCompleted }: { batch: DockerBatch; onChange: (batch: DockerBatch) => void; onClose: () => void; onCompleted: () => void }) {
  const { tr } = useI18n();
  const { openTask, refreshTasks } = useOpsDrawer();
  const [details, setDetails] = useState<Record<string, any>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const completedBatch = useRef('');
  useEffect(() => {
    let active = true;
    const load = async () => {
      const entries = await Promise.all(batch.items.filter((item) => item.task_id).map(async (item) => {
        try { return [item.task_id!, await getOperation(item.task_id!)] as const; }
        catch { return [item.task_id!, { unavailable: true }] as const; }
      }));
      if (active) setDetails(Object.fromEntries(entries));
    };
    void load();
    const timer = window.setInterval(() => void load(), 3000);
    return () => { active = false; window.clearInterval(timer); };
  }, [batch]);
  const statuses = Object.fromEntries(Object.entries(details).map(([id, detail]) => [id, detail.operation?.status || '']));
  const counts = dockerBatchCounts(batch.items, statuses);
  const batchKey = batch.items.map((item) => item.task_id || `${item.node_id}:${item.error}`).join(',');
  useEffect(() => {
    if (counts.active === 0 && completedBatch.current !== batchKey) {
      completedBatch.current = batchKey;
      onCompleted();
    }
  }, [counts.active, batchKey, onCompleted]);
  const failed = batch.items.filter((item) => dockerBatchCounts([item], statuses).failed > 0);
  const retry = async () => {
    setBusy(true); setError('');
    try {
      const result = await apiPost('/api/v1/docker/install-batch', { node_ids: failed.map((item) => item.node_id), ...(batch.version ? { version: batch.version } : {}) });
      const replacements = new Map<string, any>((result.results || []).map((item: any) => [item.node_id, item]));
      onChange({ ...batch, items: batch.items.map((item) => replacements.has(item.node_id) ? { node_name: item.node_name, ...replacements.get(item.node_id) } : item) });
      void refreshTasks();
    } catch (ex: any) { setError(ex.message); }
    finally { setBusy(false); }
  };
  return <Card title={tr('Docker 批量安装总览', 'Docker Batch Install')} actions={<Button size="sm" disabled={counts.active > 0} onClick={onClose}>{tr('收起总览', 'Dismiss')}</Button>}>
    <p role="status" className="mb-3 text-sm">{tr(`共 ${counts.total} 台 · 执行中/待确认 ${counts.active} · 成功 ${counts.success} · 失败 ${counts.failed}`, `${counts.total} hosts · Active/unknown ${counts.active} · Succeeded ${counts.success} · Failed ${counts.failed}`)}</p>
    <ErrorAlert message={error} onClose={() => setError('')} />
    <div className="space-y-2">{batch.items.map((item) => {
      const detail = item.task_id ? details[item.task_id] : null;
      const step = detail?.steps?.find((value: any) => value.status === 'running') || detail?.steps?.at(-1);
      return <div key={item.node_id} className="flex flex-wrap items-center gap-3 rounded-lg border border-slate-200 p-3 text-xs dark:border-slate-700">
        <strong title={item.node_id}>{item.node_name}</strong><StatusBadge value={item.error ? 'failed' : detail?.operation?.status || 'pending'} />
        <span className="flex-1">{item.error || detail?.operation?.error_message || (detail?.unavailable ? tr('状态暂不可用，正在重试', 'Status unavailable; retrying') : step?.name || tr('等待任务状态', 'Waiting for status'))}</span>
        {item.task_id && <Button size="sm" onClick={() => openTask(item.task_id!, item.node_name)}>{tr('步骤与日志', 'Steps & Logs')}</Button>}
      </div>;
    })}</div>
    {failed.length > 0 && <Button className="mt-3" loading={busy} onClick={() => void retry()}>{tr(`仅重试 ${failed.length} 台失败主机`, `Retry ${failed.length} failed host(s)`)}</Button>}
  </Card>;
}
