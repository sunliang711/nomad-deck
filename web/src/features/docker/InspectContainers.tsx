import { Link } from 'react-router-dom';
import { ShieldAlert } from 'lucide-react';
import { Badge, StatusBadge } from '../../components/ui';
import { useI18n } from '../../lib/i18n';
import { formatDockerPortMapping, isContainerSelectable, type InspectResult } from './inspect';
import type { HostInspectState } from './useHostInspect';

/** Host containers, telling Nomad-managed from other containers, with cleanup of stopped ones. */
export function InspectContainers({ inspect, data, isAdmin }: { inspect: HostInspectState; data: InspectResult; isAdmin: boolean }) {
  const { tr } = useI18n();
  const { selectedContainerIDs, setSelectedContainerIDs, cleanupLocked, orphanContainers } = inspect;
  const inspectData = data;
  return (
    <div id="docker-containers-details" className="min-w-0 rounded-xl border border-indigo-200/80 bg-indigo-50/20 p-3.5 dark:border-indigo-500/30 dark:bg-indigo-950/15 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          {tr(`宿主机容器清单（${inspectData.containers.length}）`, `Host Containers (${inspectData.containers.length})`)}
        </div>
        {orphanContainers.length > 0 && (
          <Badge tone="amber">
            <span className="inline-flex items-center gap-1">
              <ShieldAlert className="h-3 w-3" />
              {tr(`发现 ${orphanContainers.length} 个非 Nomad 容器`, `${orphanContainers.length} non-Nomad container(s)`)}
            </span>
          </Badge>
        )}
      </div>
      {inspectData.containers.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-200 p-4 text-xs text-slate-500 dark:border-slate-700">
          {tr('当前宿主机没有任何容器（运行中或已停止）。', 'No containers found on this host.')}
        </div>
      ) : (
        <div className="max-h-72 overflow-auto rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-950/60">
          <table className="w-full min-w-[800px] text-left text-xs">
            <thead className="sticky top-0 bg-slate-50 dark:bg-slate-950">
              <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-800">
                {isAdmin && <th className="w-10 px-3 py-2">{tr('选择', 'Select')}</th>}
                <th className="px-3 py-2">{tr('容器名称 / ID', 'Container / ID')}</th>
                <th className="px-3 py-2">{tr('镜像', 'Image')}</th>
                <th className="px-3 py-2">{tr('状态', 'State')}</th>
                <th className="px-3 py-2">{tr('是否可清理', 'Cleanable')}</th>
                <th className="px-3 py-2">{tr('归属来源', 'Ownership')}</th>
                <th className="px-3 py-2">{tr('端口映射', 'Port Mappings')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
              {inspectData.containers.map((c) => (
                <tr key={c.id}>
                  {isAdmin && <td className="px-3 py-2.5"><input type="checkbox" aria-label={tr(`选择容器 ${c.name || c.id}`, `Select container ${c.name || c.id}`)} checked={selectedContainerIDs.has(c.id)} disabled={cleanupLocked || !isContainerSelectable(c)} onChange={(e) => setSelectedContainerIDs((cur) => { const next = new Set(cur); if (e.target.checked) next.add(c.id); else next.delete(c.id); return next; })} /></td>}
                  <td className="px-3 py-2.5">
                    <div className="font-medium text-slate-900 dark:text-slate-100">{c.name || '-'}</div>
                    <div className="font-mono text-[11px] text-slate-500">{c.id}</div>
                  </td>
                  <td className="px-3 py-2.5 font-mono text-slate-700 dark:text-slate-300">{c.image}</td>
                  <td className="px-3 py-2.5">
                    <StatusBadge value={c.state} />
                    <div className="mt-0.5 text-[11px] text-slate-500">{c.status}</div>
                  </td>
                  <td className="px-3 py-2.5">
                    <Badge tone={!inspectData.inspect_error && isContainerSelectable(c) ? 'green' : 'neutral'}>{inspectData.inspect_error ? tr('无法判断', 'Unknown') : isContainerSelectable(c) ? tr('可清理', 'Yes') : tr('不可清理', 'No')}</Badge>
                    <div className="mt-1 text-[11px] text-slate-500">{isContainerSelectable(c) ? c.is_nomad_managed ? tr('Nomad 管理；删除将丢失日志和可写层', 'Nomad managed; logs and writable layer will be lost') : tr('删除将丢失日志和可写层', 'Logs and writable layer will be lost') : tr('运行中或状态不允许清理', 'Active or unsupported state')}</div>
                  </td>
                  <td className="px-3 py-2.5">
                    {c.is_nomad_managed ? (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge tone="blue">Nomad</Badge>
                        {c.nomad_job_id && (
                          <Link to="/jobs" className="font-mono text-indigo-600 hover:underline dark:text-indigo-400">
                            {c.nomad_job_id}
                          </Link>
                        )}
                      </div>
                    ) : (
                      <Badge tone="amber">{tr('非 Nomad / 外部容器', 'Non-Nomad / External')}</Badge>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2.5 font-mono text-[11px] text-slate-700 dark:text-slate-300">
                    {c.port_mappings?.length ? c.port_mappings.map((mapping, idx) => (
                      <div key={idx}>{formatDockerPortMapping(mapping)}</div>
                    )) : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
