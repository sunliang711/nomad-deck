import { useEffect, useState } from 'react';
import { getClientDetail } from '../../api/nomad.ts';
import { fmtBytes } from '../../lib/api';
import { useI18n } from '../../lib/i18n';
import { Drawer } from '../../components/Drawer';
import { Badge, ErrorAlert, StatusBadge } from '../../components/ui';

// NomadClientDetailDrawer 展示 Nomad 实际注册的 Client 节点信息：Meta、驱动健康、
// Host Volume、资源与运行实例。这里是 Nomad 的“生效结果”，可用来核对节点配置是否如期生效。
export function NomadClientDetailDrawer({
  clusterId,
  nodeId,
  onClose,
}: {
  clusterId: string;
  nodeId: string;
  onClose: () => void;
}) {
  const { tr } = useI18n();
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState('');

  useEffect(() => {
    let active = true;
    setData(null);
    setErr('');
    getClientDetail(clusterId, nodeId)
      .then((r) => active && setData(r))
      .catch((ex) => active && setErr(ex?.message || tr('读取节点详情失败', 'Failed to load node details')));
    return () => {
      active = false;
    };
  }, [clusterId, nodeId, tr]);

  const node = data?.node || {};
  const attrs: Record<string, string> = node.Attributes || {};
  const meta: Record<string, string> = node.Meta || {};
  const drivers: Record<string, any> = node.Drivers || {};
  const volumes: Record<string, any> = node.HostVolumes || {};
  const res = node.NodeResources || {};
  const allocs: any[] = Array.isArray(data?.allocations) ? data.allocations : [];
  const running = allocs.filter((a) => a.ClientStatus === 'running');

  const row = (k: string, v: React.ReactNode) => (
    <div key={k} className="grid grid-cols-[140px_1fr] gap-2 py-1">
      <span className="text-slate-500 dark:text-slate-400">{k}</span>
      <span className="break-all font-mono text-slate-800 dark:text-slate-100">{v || '-'}</span>
    </div>
  );

  return (
    <Drawer title={node.Name || tr('Client 节点详情', 'Client Node')} subtitle={nodeId} onClose={onClose} width="lg">
      <ErrorAlert message={err} onClose={() => setErr('')} />
      {!data && !err && <p role="status" className="text-sm text-slate-500">{tr('正在读取…', 'Loading...')}</p>}
      {data && (
        <div className="space-y-5 text-xs">
          <section>
            <h4 className="mb-1.5 font-semibold text-slate-800 dark:text-slate-100">{tr('概况', 'Overview')}</h4>
            {row(tr('状态', 'Status'), <StatusBadge value={node.Status} />)}
            {row(tr('调度资格', 'Eligibility'), node.SchedulingEligibility === 'eligible' ? tr('允许调度', 'Eligible') : tr('不可调度', 'Ineligible'))}
            {row('Datacenter', node.Datacenter)}
            {row('Node Pool', node.NodePool)}
            {row(tr('地址', 'Address'), node.HTTPAddr)}
            {row(tr('系统', 'OS'), [attrs['os.name'], attrs['os.version'], attrs['kernel.version']].filter(Boolean).join(' '))}
            {row('Nomad', attrs['nomad.version'])}
            {row('CPU', res.Cpu?.CpuShares ? `${res.Cpu.CpuShares} MHz · ${attrs['cpu.numcores'] || '?'} ${tr('核', 'cores')}` : attrs['cpu.totalcompute'])}
            {row(tr('内存', 'Memory'), res.Memory?.MemoryMB ? fmtBytes(res.Memory.MemoryMB * 1024 * 1024) : '')}
            {row(tr('运行实例', 'Running allocations'), `${running.length} / ${allocs.length}`)}
          </section>

          <section>
            <h4 className="mb-1.5 font-semibold text-slate-800 dark:text-slate-100">
              Client Meta <span className="font-normal text-slate-500">{tr('（Nomad 实际生效的值）', '(as Nomad sees it)')}</span>
            </h4>
            {Object.keys(meta).length === 0 ? (
              <p className="text-slate-500">{tr('无', 'None')}</p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {Object.keys(meta)
                  .sort()
                  .map((k) => (
                    <span key={k} className="rounded-md border border-slate-200 px-2 py-0.5 font-mono dark:border-slate-700">
                      {k}={meta[k]}
                    </span>
                  ))}
              </div>
            )}
          </section>

          <section>
            <h4 className="mb-1.5 font-semibold text-slate-800 dark:text-slate-100">{tr('任务驱动', 'Task Drivers')}</h4>
            <div className="flex flex-wrap gap-1.5">
              {Object.keys(drivers)
                .sort()
                .map((name) => {
                  const d = drivers[name] || {};
                  const tone = d.Detected && d.Healthy ? 'green' : d.Detected ? 'amber' : 'neutral';
                  return (
                    <span key={name} title={d.HealthDescription || ''}>
                      <Badge tone={tone}>
                        {name} · {d.Detected ? (d.Healthy ? tr('健康', 'healthy') : tr('异常', 'unhealthy')) : tr('未启用', 'not detected')}
                      </Badge>
                    </span>
                  );
                })}
            </div>
          </section>

          <section>
            <h4 className="mb-1.5 font-semibold text-slate-800 dark:text-slate-100">Host Volumes</h4>
            {Object.keys(volumes).length === 0 ? (
              <p className="text-slate-500">{tr('无', 'None')}</p>
            ) : (
              Object.keys(volumes)
                .sort()
                .map((k) => row(k, `${volumes[k]?.Path || ''}${volumes[k]?.ReadOnly ? tr(' · 只读', ' · read-only') : ''}`))
            )}
          </section>

          {allocs.length > 0 && (
            <section>
              <h4 className="mb-1.5 font-semibold text-slate-800 dark:text-slate-100">{tr('运行实例', 'Allocations')}</h4>
              <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                {allocs.slice(0, 30).map((a) => (
                  <li key={a.ID} className="flex items-center justify-between gap-2 py-1">
                    <span className="font-mono">
                      {a.JobID} / {a.TaskGroup} <span className="text-slate-500">({String(a.ID).slice(0, 8)})</span>
                    </span>
                    <StatusBadge value={a.ClientStatus} />
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </Drawer>
  );
}
