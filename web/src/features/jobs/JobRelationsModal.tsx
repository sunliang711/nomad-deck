import { useEffect, useMemo, useState } from 'react';
import { Activity, ArrowLeft, ArrowRight, Filter, Link2, Plus, Trash2 } from 'lucide-react';
import { createJobDependency, deleteJobDependency, type JobRelation, type JobStub } from '../../api/jobs.ts';
import { Badge, Button, ErrorAlert, Input, Modal, Select, StatusBadge } from '../../components/ui';
import { useI18n } from '../../lib/i18n';
import {
  buildJobMap,
  formatJobDisplayName,
  isManualOnlyRelation,
  jobRefKey,
  peerHealth,
} from '../../lib/jobRelations';

function relationSourceLabel(sources: string[], tr: (zh: string, en: string) => string): string {
  const parts: string[] = [];
  if (sources.includes('nomad_template')) parts.push(tr('Nomad 模板', 'nomadService'));
  if (sources.includes('consul_template')) parts.push(tr('Consul 模板', 'Consul template'));
  if (sources.includes('consul_connect')) parts.push('Connect');
  if (sources.includes('traefik_nomad')) parts.push(tr('Traefik 服务发现', 'Traefik Nomad'));
  if (sources.includes('manual')) parts.push(tr('手动', 'Manual'));
  return parts.join(' + ') || tr('未知', 'Unknown');
}

export function JobRelationsModal({
  open,
  clusterId,
  job,
  allJobs,
  defaultNamespace,
  showNamespace,
  isAdmin,
  onClose,
  onChanged,
  onInspectJob,
  onFocusChain,
}: {
  open: boolean;
  clusterId: string;
  job: JobStub | null;
  allJobs: JobStub[];
  defaultNamespace: string;
  showNamespace: boolean;
  isAdmin: boolean;
  onClose: () => void;
  onChanged: () => Promise<void> | void;
  onInspectJob: (target: { id: string; namespace: string }) => void;
  onFocusChain: (key: string) => void;
}) {
  const { tr } = useI18n();
  const [targetKey, setTargetKey] = useState('');
  const [serviceName, setServiceName] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [deletingId, setDeletingId] = useState('');
  const [err, setErr] = useState('');

  const currentNs = job?.namespace || defaultNamespace;
  const currentKey = job ? jobRefKey(currentNs, job.id, defaultNamespace) : '';
  const jobMap = useMemo(() => buildJobMap(allJobs, defaultNamespace), [allJobs, defaultNamespace]);

  const targetOptions = useMemo(() => {
    if (!job) return [];
    return allJobs
      .filter((item) => !item.parent_id && jobRefKey(item.namespace, item.id, defaultNamespace) !== currentKey)
      .sort((a, b) => {
        const nsA = a.namespace || defaultNamespace;
        const nsB = b.namespace || defaultNamespace;
        if (nsA !== nsB) return nsA.localeCompare(nsB);
        return a.id.localeCompare(b.id);
      });
  }, [allJobs, job, currentKey, defaultNamespace]);

  useEffect(() => {
    if (!open) return;
    setErr('');
    setNote('');
    const first = targetOptions[0];
    if (first) {
      setTargetKey(jobRefKey(first.namespace, first.id, defaultNamespace));
      setServiceName((first.services && first.services[0]) || '');
    } else {
      setTargetKey('');
      setServiceName('');
    }
  }, [open, currentKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const selectedTarget = targetKey ? jobMap.get(targetKey) : undefined;

  const handleTargetChange = (nextKey: string) => {
    setTargetKey(nextKey);
    const nextJob = jobMap.get(nextKey);
    if (nextJob?.services?.length) {
      setServiceName(nextJob.services[0]);
    } else {
      setServiceName('');
    }
  };

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!job || !selectedTarget || busy) return;
    setBusy(true);
    setErr('');
    try {
      await createJobDependency(clusterId, {
        source_namespace: currentNs,
        source_job_id: job.id,
        target_namespace: selectedTarget.namespace || defaultNamespace,
        target_job_id: selectedTarget.id,
        service_name: serviceName.trim(),
        note: note.trim(),
      });
      setNote('');
      await onChanged();
    } catch (ex: unknown) {
      setErr(ex instanceof Error ? ex.message : tr('添加调用关系失败', 'Failed to add dependency'));
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteManual = async (depId: string) => {
    if (!depId || deletingId) return;
    setDeletingId(depId);
    setErr('');
    try {
      await deleteJobDependency(clusterId, depId);
      await onChanged();
    } catch (ex: unknown) {
      setErr(ex instanceof Error ? ex.message : tr('删除调用关系失败', 'Failed to remove dependency'));
    } finally {
      setDeletingId('');
    }
  };

  const renderPeerRow = (rel: JobRelation, direction: 'out' | 'in') => {
    const peerNs = rel.namespace || defaultNamespace;
    const peer = jobMap.get(jobRefKey(peerNs, rel.job_id, defaultNamespace));
    const health = peerHealth(peer);
    const manualOnly = isManualOnlyRelation(rel);
    return (
      <div
        key={`${direction}:${peerNs}:${rel.job_id}:${rel.service || ''}:${rel.manual_id || ''}`}
        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200/80 bg-slate-50/60 px-3 py-2 text-xs dark:border-slate-800 dark:bg-slate-950/40"
      >
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          {direction === 'out' ? (
            <ArrowRight className="h-3.5 w-3.5 text-indigo-500 shrink-0" />
          ) : (
            <ArrowLeft className="h-3.5 w-3.5 text-emerald-500 shrink-0" />
          )}
          <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">
            {formatJobDisplayName(peerNs, rel.job_id, showNamespace || peerNs !== currentNs, defaultNamespace)}
          </span>
          {rel.service && (
            <Badge tone="blue">
              <span className="font-mono">{rel.service}</span>
            </Badge>
          )}
          <StatusBadge value={health === 'missing' ? 'unknown' : health} label={health === 'missing' ? tr('不在列表', 'Not listed') : undefined} />
          <Badge tone={manualOnly ? 'purple' : 'neutral'}>{relationSourceLabel(rel.sources, tr)}</Badge>
          {rel.note && <span className="text-slate-500 dark:text-slate-400">· {rel.note}</span>}
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {peer && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                onClose();
                onInspectJob({ id: peer.id, namespace: peer.namespace || defaultNamespace });
              }}
            >
              <Activity className="h-3.5 w-3.5" />
              <span>{tr('运行态', 'Runtime')}</span>
            </Button>
          )}
          {isAdmin && rel.manual_id && (
            <Button
              size="sm"
              variant="ghost"
              loading={deletingId === rel.manual_id}
              title={tr('移除手动关联', 'Remove manual dependency')}
              onClick={() => void handleDeleteManual(rel.manual_id!)}
            >
              <Trash2 className="h-3.5 w-3.5 text-rose-500" />
            </Button>
          )}
        </div>
      </div>
    );
  };

  if (!job) return null;

  const liveJob = jobMap.get(currentKey) || job;
  const services = liveJob.services || [];
  const calls = liveJob.calls || [];
  const calledBy = liveJob.called_by || [];

  return (
    <Modal
      open={open}
      onClose={onClose}
      wide
      title={tr(`服务调用关系 · ${formatJobDisplayName(currentNs, liveJob.id, showNamespace, defaultNamespace)}`, `Service Relations · ${formatJobDisplayName(currentNs, liveJob.id, showNamespace, defaultNamespace)}`)}
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2 w-full">
          <Button
            size="sm"
            onClick={() => {
              onFocusChain(currentKey);
              onClose();
            }}
          >
            <Filter className="h-3.5 w-3.5" />
            <span>{tr('仅看上下游链路', 'Filter Connected Chain')}</span>
          </Button>
          <Button size="sm" variant="primary" onClick={onClose}>
            {tr('完成', 'Done')}
          </Button>
        </div>
      }
    >
      <div className="space-y-4 text-xs">
        <ErrorAlert message={err} onClose={() => setErr('')} />

        <div className="space-y-1.5">
          <div className="font-medium text-slate-700 dark:text-slate-300">
            {tr('对外提供的服务 (service)', 'Provided Services')}
          </div>
          {services.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {services.map((svc) => (
                <Badge key={svc} tone="green">
                  <span className="font-mono">{svc}</span>
                </Badge>
              ))}
            </div>
          ) : (
            <p className="text-slate-400 dark:text-slate-500">
              {tr('未注册 service 块。若通过固定端口或手动关联被调用，下方仍会显示调用方。', 'No service block registered. Manual callers still appear below.')}
            </p>
          )}
        </div>

        <div className="space-y-2">
          <div className="font-medium text-slate-700 dark:text-slate-300">
            {tr(`调用的上游服务 (${calls.length})`, `Upstream Dependencies (${calls.length})`)}
          </div>
          {calls.length === 0 ? (
            <p className="rounded-lg border border-dashed border-slate-200 px-3 py-2 text-slate-400 dark:border-slate-800 dark:text-slate-500">
              {tr('暂未发现调用其他 Job 的服务。', 'No outgoing service dependencies detected.')}
            </p>
          ) : (
            <div className="space-y-1.5">{calls.map((rel) => renderPeerRow(rel, 'out'))}</div>
          )}
        </div>

        <div className="space-y-2">
          <div className="font-medium text-slate-700 dark:text-slate-300">
            {tr(`被以下 Job 调用 (${calledBy.length})`, `Called By (${calledBy.length})`)}
          </div>
          {calledBy.length === 0 ? (
            <p className="rounded-lg border border-dashed border-slate-200 px-3 py-2 text-slate-400 dark:border-slate-800 dark:text-slate-500">
              {tr('暂无其他 Job 调用此任务。', 'No other jobs call this job.')}
            </p>
          ) : (
            <div className="space-y-1.5">{calledBy.map((rel) => renderPeerRow(rel, 'in'))}</div>
          )}
        </div>

        {isAdmin && (
          <form onSubmit={(e) => void handleAdd(e)} className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/50">
            <div className="flex items-center gap-1.5 font-medium text-slate-800 dark:text-slate-200">
              <Link2 className="h-3.5 w-3.5 text-indigo-500" />
              <span>{tr('手动补充调用关系（仅限本集群）', 'Add Manual Dependency (Same Cluster)')}</span>
            </div>
            {targetOptions.length === 0 ? (
              <p className="text-slate-500 dark:text-slate-400">
                {tr('当前列表没有其他可关联的 Job。', 'No other jobs available in this list to link.')}
              </p>
            ) : (
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                <div>
                  <label className="mb-1 block text-[11px] text-slate-500 dark:text-slate-400">
                    {tr('被调用的 Job', 'Target Job')}
                  </label>
                  <Select size="sm" value={targetKey} onChange={(e) => handleTargetChange(e.target.value)}>
                    {targetOptions.map((opt) => {
                      const k = jobRefKey(opt.namespace, opt.id, defaultNamespace);
                      const ns = opt.namespace || defaultNamespace;
                      const label = showNamespace || ns !== currentNs ? `${ns}/${opt.id}` : opt.id;
                      return (
                        <option key={k} value={k}>
                          {label}
                        </option>
                      );
                    })}
                  </Select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-slate-500 dark:text-slate-400">
                    {tr('服务名（可选）', 'Service Name (Optional)')}
                  </label>
                  <Input
                    value={serviceName}
                    onChange={(e) => setServiceName(e.target.value)}
                    placeholder={tr('例：redis', 'e.g. redis')}
                    list="job-relation-services"
                  />
                  {selectedTarget?.services?.length ? (
                    <datalist id="job-relation-services">
                      {selectedTarget.services.map((svc) => (
                        <option key={svc} value={svc} />
                      ))}
                    </datalist>
                  ) : null}
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-slate-500 dark:text-slate-400">
                    {tr('用途备注（可选）', 'Note (Optional)')}
                  </label>
                  <Input
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder={tr('例：会话缓存', 'e.g. session cache')}
                  />
                </div>
              </div>
            )}
            {targetOptions.length > 0 && (
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  {tr('适合固定 IP/域名调用等无法从模板自动扫描的场景；已用 nomadService 的会自动发现。', 'Useful when callers connect via fixed host/IP instead of nomadService templates.')}
                </span>
                <Button type="submit" size="sm" variant="primary" loading={busy} disabled={!targetKey}>
                  <Plus className="h-3.5 w-3.5" />
                  <span>{tr('添加关联', 'Add Link')}</span>
                </Button>
              </div>
            )}
          </form>
        )}
      </div>
    </Modal>
  );
}
