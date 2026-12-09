import { MoreHorizontal, Terminal } from 'lucide-react';
import { dockerModeLabelOf, dockerStatusLabelOf } from '../docker/labels';
import { formatDiskCompactBytes, formatDiskMountsTooltip, normalizeDiskSummary } from './diskMetrics';
import { infraHostPath } from './navigation';
import { formatCompactBytes, formatHostOS } from './format';
import { HostIdentityLink } from '../../components/HostIdentityLink';
import { Badge, Button, StatusBadge } from '../../components/ui';
import { HostRowMenu } from './HostRowMenu';
import type { InfraPageState } from './useInfraPage';

/** Managed host table with load bars and row actions. */
export function HostTable({ v }: { v: InfraPageState }) {
  const { isAdmin, navigate, locale, isEn, tr, nodes, openMenu, setOpenMenu, openPushModal, testNode, openTerminalFor } = v;
  return (
    <>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-800">
                    <th className="py-2.5 pl-2 pr-4">{tr('主机 / SSH 地址', 'Host / SSH')}</th>
                    <th className="py-2.5 pr-4">{tr('状态', 'Status')}</th>
                    <th className="py-2.5 pr-4 min-w-[210px]">{tr('CPU / 内存 / 磁盘', 'CPU / Mem / Disk')}</th>
                    <th className="py-2.5 pr-4">{tr('系统 / 内核', 'OS / Kernel')}</th>
                    <th className="py-2.5 pr-4">Docker</th>
                    <th className="py-2.5 text-right">{tr('操作', 'Actions')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {nodes.map((n) => {
                    const cpuPct = typeof n.cpu_percent === 'number' && n.cpu_percent >= 0 ? n.cpu_percent : null;
                    const memPct = typeof n.mem_percent === 'number' && n.mem_percent >= 0 ? n.mem_percent : null;
                    const disk = normalizeDiskSummary(n);
                    const diskTooltip = formatDiskMountsTooltip(disk.mounts, isEn);
                    const dockerModeLabel = dockerModeLabelOf(n.docker_mode, locale);
                    const dockerRunning = n.docker_status === 'running' || n.docker_status === 'active';
                    const dockerStatusLabel = dockerRunning ? dockerStatusLabelOf(n.docker_status, locale) : tr('未运行', 'Not Running');
                    const osDisplay = formatHostOS(n.os_info, n.arch);
                    return (
                    <tr key={n.id}>
                      <td className="py-2 pr-3">
                        <HostIdentityLink
                          to={infraHostPath(n.id)}
                          name={n.name}
                          address={`${n.ssh_user}@${n.host}:${n.ssh_port}`}
                          controlPlaneBadge={
                            n.is_control_plane_host
                              ? {
                                  label: tr('同机', 'Co-located'),
                                  tone: 'amber',
                                  tip: n.control_plane_in_docker
                                    ? tr(
                                        '该主机与 NomadDeck 控制面同机，且当前控制面运行在 Docker 容器中：请勿在本页重装或重启该主机 Docker，否则会中断控制面服务；组成多节点集群时，请在集群配置中将管理地址（advertise_addr）设为真实内网 IP 而非 127.0.0.1。',
                                        'Co-located with NomadDeck control plane running inside a Docker container: do not reinstall or restart Docker here, as it will interrupt the control plane; use a real private IP (not 127.0.0.1) for advertise_addr in multi-node clusters.',
                                      )
                                    : tr(
                                        '该主机与 NomadDeck 控制面同机：组成多节点集群时，请在集群配置中将管理地址（advertise_addr）设为真实内网 IP 而非 127.0.0.1。',
                                        'Co-located with NomadDeck control plane: use a real private IP (not 127.0.0.1) for advertise_addr in multi-node clusters.',
                                      ),
                                }
                              : null
                          }
                        />
                      </td>
                      <td className="py-3.5 pr-4 whitespace-nowrap">
                        <StatusBadge value={n.status || 'unknown'} />
                        {n.status === 'online' && (n.time_sync === 'unsynced' || n.time_sync === 'skewed') && (
                          <div className="mt-1 text-[11px] text-amber-600 dark:text-amber-400">{tr('待校时', 'Clock Skew')}</div>
                        )}
                        {n.status === 'offline' && n.last_error && (
                          <div
                            title={n.last_error}
                            className="mt-1 max-w-[180px] truncate font-mono text-[11px] text-rose-600 dark:text-rose-400"
                          >
                            {n.last_error}
                          </div>
                        )}
                      </td>
                      <td className="py-3.5 pr-4 min-w-[210px]">
                        <div className="space-y-1.5 text-[11px]">
                          <div>
                            <div className="flex items-center justify-between gap-2 whitespace-nowrap">
                              <span className="text-slate-500">CPU{n.cpu_cores > 0 ? ` · ${n.cpu_cores}C` : ''}</span>
                              <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">{cpuPct !== null ? `${cpuPct.toFixed(1)}%` : '-'}</span>
                            </div>
                            <div className="mt-0.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                              <div
                                className={`h-full rounded-full ${cpuPct !== null && cpuPct >= 85 ? 'bg-rose-500' : cpuPct !== null && cpuPct >= 65 ? 'bg-amber-500' : 'bg-emerald-500'}`}
                                style={{ width: `${Math.min(100, Math.max(0, cpuPct ?? 0))}%` }}
                              />
                            </div>
                          </div>
                          <div>
                            <div className="flex items-center justify-between gap-2 whitespace-nowrap">
                              <span className="text-slate-500 tabular-nums">
                                {tr('内存', 'Mem')}{n.mem_total_bytes > 0 ? ` ${formatCompactBytes(n.mem_used_bytes)}/${formatCompactBytes(n.mem_total_bytes)}` : ''}
                              </span>
                              <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">{memPct !== null ? `${memPct.toFixed(1)}%` : '-'}</span>
                            </div>
                            <div className="mt-0.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                              <div
                                className={`h-full rounded-full ${memPct !== null && memPct >= 85 ? 'bg-rose-500' : memPct !== null && memPct >= 65 ? 'bg-amber-500' : 'bg-sky-500'}`}
                                style={{ width: `${Math.min(100, Math.max(0, memPct ?? 0))}%` }}
                              />
                            </div>
                          </div>
                          <div title={diskTooltip}>
                            <div className="flex items-center justify-between gap-2 whitespace-nowrap">
                              <span className="text-slate-500 tabular-nums">
                                {tr('磁盘', 'Disk')}
                                {disk.mount !== '/' && <span className="ml-1 font-mono text-[10px] text-slate-400">({disk.mount})</span>}
                                {disk.totalBytes > 0 ? ` ${formatDiskCompactBytes(disk.usedBytes)}/${formatDiskCompactBytes(disk.totalBytes)}` : ''}
                              </span>
                              <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
                                {disk.percent !== null ? `${disk.percent.toFixed(1)}%` : '-'}
                              </span>
                            </div>
                            <div className="mt-0.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                              <div
                                className={`h-full rounded-full ${disk.percent !== null && disk.percent >= 85 ? 'bg-rose-500' : disk.percent !== null && disk.percent >= 65 ? 'bg-amber-500' : 'bg-indigo-500'}`}
                                style={{ width: `${Math.min(100, Math.max(0, disk.percent ?? 0))}%` }}
                              />
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="py-3.5 pr-4 max-w-[220px]">
                        <div className="truncate font-medium text-slate-800 dark:text-slate-200" title={n.os_info || ''}>
                          {osDisplay.primary}
                        </div>
                        <div className="mt-0.5 truncate font-mono text-[11px] text-slate-500" title={`${n.os_info || ''} (${n.arch || ''})`}>
                          {osDisplay.secondary}
                        </div>
                      </td>
                      <td className="py-3.5 pr-4 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <span
                            role="img"
                            aria-label={dockerStatusLabel}
                            title={dockerStatusLabel}
                            className={`h-2 w-2 shrink-0 rounded-full ${dockerRunning ? 'bg-emerald-500' : 'bg-rose-500'}`}
                          />
                          <Badge tone={n.docker_mode === 'absent' ? 'neutral' : 'blue'}>{dockerModeLabel}</Badge>
                          {n.docker_version && <span className="font-mono text-[11px] text-slate-600 dark:text-slate-300">{n.docker_version}</span>}
                        </div>
                      </td>
                      <td className="py-3.5 text-right">
                        <div className="relative inline-flex items-center justify-end gap-1.5 whitespace-nowrap">
                          {isAdmin && n.status !== 'online' && (
                            <Button size="sm" variant="primary" onClick={() => openPushModal(n)}>
                              {tr('推送公钥', 'Push Key')}
                            </Button>
                          )}
                          <Button size="sm" onClick={() => navigate(infraHostPath(n.id))}>
                            {tr('详情', 'Details')}
                          </Button>
                          {isAdmin && (
                            <Button size="sm" onClick={() => void testNode(n)}>
                              {tr('测试连接', 'Test SSH')}
                            </Button>
                          )}
                          {isAdmin && (
                            <Button size="sm" onClick={() => openTerminalFor(n)}>
                              <Terminal className="h-3.5 w-3.5" />
                              {tr('打开终端', 'Open Terminal')}
                            </Button>
                          )}
                          {isAdmin && (
                            <>
                            <Button
                              size="sm"
                              aria-label={tr(`更多操作：${n.name}`, `More actions: ${n.name}`)}
                              aria-expanded={openMenu?.id === n.id}
                              onClick={(e) => {
                                e.stopPropagation();
                                const rect = e.currentTarget.getBoundingClientRect();
                                const flipUp = rect.bottom + 260 > window.innerHeight;
                                const top = flipUp ? Math.max(8, rect.top - 248) : rect.bottom + 6;
                                const right = Math.max(8, window.innerWidth - rect.right);
                                setOpenMenu((cur) => (cur?.id === n.id ? null : { id: n.id, top, right }));
                              }}
                            >
                              <MoreHorizontal className="h-3.5 w-3.5" />
                            </Button>
                            <HostRowMenu v={v} n={n} />
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
    </>
  );
}
