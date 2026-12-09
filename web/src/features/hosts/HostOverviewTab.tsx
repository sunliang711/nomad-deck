import { Link } from 'react-router-dom';
import { fmtBytes } from '../../lib/api';
import { dockerHostPath } from '../docker/navigation';
import { dockerStatusLabelOf } from '../docker/labels';
import { formatDiskMountsTooltip } from './diskMetrics';
import { Badge, Card } from '../../components/UI';
import { HostPreflightBanner } from './HostPreflightBanner';
import type { HostRecord, InfraPageState } from './useInfraPage';
import type { HostDetailView } from './detailView';

/** Live resources, system facts and disk mounts. */
export function HostOverviewTab({ v, dn, d }: { v: InfraPageState; dn: HostRecord; d: HostDetailView }) {
  const { locale, isEn, tr } = v;
  const { dp, cpuPct, memPct, detailDisk, dockerModeLabel } = d;
  return (
    <>
                  <div className="space-y-4">
                    <HostPreflightBanner v={v} dn={dn} d={d} />
                    <Card title={tr('实时资源与系统', 'Live Resources & OS')}>
                      <div className="space-y-4 text-xs">
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                          <div className="space-y-1.5">
                            <div className="flex justify-between text-slate-500">
                              <span>CPU{dn.cpu_cores > 0 ? tr(` (${dn.cpu_cores} 核)`, ` (${dn.cpu_cores} cores)`) : ''}</span>
                              <span className="font-mono text-slate-800 dark:text-slate-200">{cpuPct !== null ? `${cpuPct.toFixed(1)}%` : '-'}</span>
                            </div>
                            <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                              <div
                                className={`h-full rounded-full ${cpuPct !== null && cpuPct >= 85 ? 'bg-rose-500' : cpuPct !== null && cpuPct >= 65 ? 'bg-amber-500' : 'bg-emerald-500'}`}
                                style={{ width: `${Math.min(100, Math.max(0, cpuPct ?? 0))}%` }}
                              />
                            </div>
                          </div>
                          <div className="space-y-1.5">
                            <div className="flex justify-between text-slate-500">
                              <span>{tr('内存', 'Memory')}{dn.mem_total_bytes > 0 ? ` (${fmtBytes(dn.mem_used_bytes)}/${fmtBytes(dn.mem_total_bytes)})` : ''}</span>
                              <span className="font-mono text-slate-800 dark:text-slate-200">{memPct !== null ? `${memPct.toFixed(1)}%` : '-'}</span>
                            </div>
                            <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                              <div
                                className={`h-full rounded-full ${memPct !== null && memPct >= 85 ? 'bg-rose-500' : memPct !== null && memPct >= 65 ? 'bg-amber-500' : 'bg-sky-500'}`}
                                style={{ width: `${Math.min(100, Math.max(0, memPct ?? 0))}%` }}
                              />
                            </div>
                          </div>
                          <div className="space-y-1.5" title={formatDiskMountsTooltip(detailDisk.mounts, isEn)}>
                            <div className="flex justify-between gap-2 text-slate-500">
                              <span className="truncate">
                                {tr('磁盘', 'Disk')}
                                <span className="ml-1 font-mono text-[11px] text-slate-400">({detailDisk.mount})</span>
                                {detailDisk.totalBytes > 0 ? ` (${fmtBytes(detailDisk.usedBytes)}/${fmtBytes(detailDisk.totalBytes)})` : ''}
                              </span>
                              <span className="shrink-0 font-mono text-slate-800 dark:text-slate-200">
                                {detailDisk.percent !== null ? `${detailDisk.percent.toFixed(1)}%` : '-'}
                              </span>
                            </div>
                            <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                              <div
                                className={`h-full rounded-full ${detailDisk.percent !== null && detailDisk.percent >= 85 ? 'bg-rose-500' : detailDisk.percent !== null && detailDisk.percent >= 65 ? 'bg-amber-500' : 'bg-indigo-500'}`}
                                style={{ width: `${Math.min(100, Math.max(0, detailDisk.percent ?? 0))}%` }}
                              />
                            </div>
                          </div>
                        </div>

                        <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-3 pt-3 border-t border-slate-100 dark:border-slate-800">
                          <div>
                            <dt className="text-slate-500">{tr('操作系统', 'Operating System')}</dt>
                            <dd className="mt-0.5 text-slate-900 dark:text-slate-100">{dn.os_info || '-'}</dd>
                          </div>
                          <div>
                            <dt className="text-slate-500">{tr('架构 / 家族', 'Arch / Family')}</dt>
                            <dd className="mt-0.5 font-mono text-slate-900 dark:text-slate-100">
                              {[dn.arch, dn.os_family, dn.os_codename].filter(Boolean).join(' · ') || '-'}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-slate-500">{tr('内核版本', 'Kernel')}</dt>
                            <dd className="mt-0.5 font-mono text-slate-900 dark:text-slate-100">{dp?.kernel || '-'}</dd>
                          </div>
                          <div>
                            <dt className="text-slate-500">{tr('包管理器', 'Package Manager')}</dt>
                            <dd className="mt-0.5 font-mono text-slate-900 dark:text-slate-100">{dn.package_manager || '-'}</dd>
                          </div>
                          <div className="sm:col-span-2">
                            <dt className="text-slate-500">Docker Engine</dt>
                            <dd className="mt-0.5 flex flex-wrap items-center gap-2">
                              <Badge tone={dn.docker_mode === 'absent' ? 'neutral' : 'blue'}>{dockerModeLabel}</Badge>
                              {dn.docker_version && <span className="font-mono text-slate-800 dark:text-slate-200">{dn.docker_version}</span>}
                              {dockerStatusLabelOf(dn.docker_status, locale) && <span className="text-slate-500">{dockerStatusLabelOf(dn.docker_status, locale)}</span>}
                              {dn.docker_mode && dn.docker_mode !== 'absent' && (
                                <Link
                                  to={dockerHostPath(dn.id, 'inspect')}
                                  className="text-indigo-600 hover:underline dark:text-indigo-400"
                                >
                                  {tr('巡检与清理 →', 'Inspect & Prune →')}
                                </Link>
                              )}
                            </dd>
                          </div>
                        </dl>

                        {detailDisk.mounts.length > 0 && (
                          <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2">
                            <div className="flex items-center justify-between text-xs font-medium text-slate-700 dark:text-slate-300">
                              <span>{tr('磁盘挂载分区明细', 'Disk Mounts')}</span>
                              <span className="text-[11px] font-normal text-slate-400">
                                {tr(`默认展示路径：${detailDisk.defaultPath} → ${detailDisk.mount}`, `Default path: ${detailDisk.defaultPath} → ${detailDisk.mount}`)}
                              </span>
                            </div>
                            <div className="overflow-x-auto">
                              <table className="w-full text-left text-[11px]">
                                <thead>
                                  <tr className="border-b border-slate-100 text-slate-500 dark:border-slate-800">
                                    <th className="py-1.5 pr-3">{tr('挂载点', 'Mount')}</th>
                                    <th className="py-1.5 pr-3">{tr('设备 / 类型', 'Device / FS')}</th>
                                    <th className="py-1.5 pr-3">{tr('总容量', 'Total')}</th>
                                    <th className="py-1.5 pr-3">{tr('已用', 'Used')}</th>
                                    <th className="py-1.5 pr-3">{tr('可用空闲', 'Available')}</th>
                                    <th className="py-1.5 text-right">{tr('使用率', 'Usage')}</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                                  {detailDisk.mounts.map((m) => (
                                    <tr key={m.mount_point}>
                                      <td className="py-1.5 pr-3 font-mono text-slate-900 dark:text-slate-100">
                                        {m.mount_point}
                                        {m.mount_point === detailDisk.mount && (
                                          <span className="ml-1.5 rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-sans font-medium text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-300">
                                            {tr('默认', 'Default')}
                                          </span>
                                        )}
                                      </td>
                                      <td className="py-1.5 pr-3 font-mono text-slate-500 dark:text-slate-400">
                                        {m.device}{m.fs_type ? ` (${m.fs_type})` : ''}
                                      </td>
                                      <td className="py-1.5 pr-3 font-mono text-slate-700 dark:text-slate-300">{fmtBytes(m.total_bytes)}</td>
                                      <td className="py-1.5 pr-3 font-mono text-slate-700 dark:text-slate-300">{fmtBytes(m.used_bytes)}</td>
                                      <td className="py-1.5 pr-3 font-mono font-medium text-emerald-700 dark:text-emerald-400">{fmtBytes(m.avail_bytes)}</td>
                                      <td className={`py-1.5 text-right font-mono ${m.percent >= 85 ? 'font-semibold text-rose-600 dark:text-rose-400' : m.percent >= 65 ? 'text-amber-600 dark:text-amber-400' : 'text-slate-700 dark:text-slate-300'}`}>
                                        {m.percent.toFixed(1)}%
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          </div>
                        )}
                      </div>
                    </Card>
                  </div>
    </>
  );
}
