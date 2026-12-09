import { ChevronDown, ChevronUp, HardDrive } from 'lucide-react';
import { Badge } from '../../components/ui';
import { useI18n } from '../../lib/i18n';
import { dockerModeLabelOf } from './labels';
import { type InspectResult } from './inspect';
import type { DiskDetails } from './types';
import type { HostInspectState } from './useHostInspect';

/** Disk usage cards (docker system df); a card with details toggles its list below. */
export function InspectDiskUsage({ inspect, data }: { inspect: HostInspectState; data: InspectResult }) {
  const { locale, tr } = useI18n();
  const { diskDetail, setDiskDetail, inspectImages, inspectVolumes } = inspect;
  const inspectData = data;
  return (
    <>
                          <div className="flex items-center justify-between">
                            <div className="text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                              <HardDrive className="h-3.5 w-3.5 text-indigo-500" />
                              <span>{tr('磁盘空间占用 (docker system df)', 'Disk Usage (docker system df)')}</span>
                            </div>
                            <div className="flex items-center gap-2 text-xs">
                              <Badge tone="blue">{dockerModeLabelOf(inspectData.mode, locale)}</Badge>
                              <span className="font-mono text-slate-600 dark:text-slate-300">{inspectData.version || '-'}</span>
                            </div>
                          </div>
                          {inspectData.disk_usage.length === 0 ? (
                            <div className="rounded-xl border border-dashed border-slate-200 p-4 text-xs text-slate-500 dark:border-slate-700">
                              {tr('暂未采集到空间统计数据。', 'No disk usage data returned.')}
                            </div>
                          ) : (
                            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                              {inspectData.disk_usage.map((row) => {
                                const type = row.type.toLowerCase();
                                const detail = type === 'local volumes' ? 'local-volumes' : type === 'build cache' ? 'build-cache' : type;
                                const counts: Record<DiskDetails, number> = {
                                  images: inspectImages.length,
                                  containers: inspectData.containers.length,
                                  'local-volumes': inspectVolumes.length,
                                  'build-cache': Number(row.total_count) || 0,
                                };
                                const hasDetails = detail === 'images' || detail === 'containers' || detail === 'local-volumes' || detail === 'build-cache';
                                const expanded = hasDetails && diskDetail === detail;
                                const CardTag = hasDetails ? 'button' : 'div';
                                return (
                                  <CardTag
                                    key={row.type}
                                    {...(hasDetails && {
                                      type: 'button' as const,
                                      'aria-expanded': expanded,
                                      'aria-controls': expanded ? `docker-${detail}-details` : undefined,
                                      onClick: () => setDiskDetail((current) => current === detail ? null : detail),
                                    })}
                                    className={`rounded-xl border p-3 ${hasDetails ? 'cursor-pointer text-left transition hover:border-indigo-300 dark:hover:border-indigo-500/40' : ''} ${
                                      expanded
                                        ? 'border-indigo-300 bg-indigo-50/40 dark:border-indigo-500/50 dark:bg-indigo-500/10'
                                        : 'border-slate-200/80 bg-slate-50/70 dark:border-slate-800 dark:bg-slate-950/50'
                                    }`}
                                  >
                                    <div className="flex items-center justify-between gap-2">
                                      <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">{row.type}</span>
                                      {hasDetails && (
                                        <span className="inline-flex items-center gap-0.5 text-[11px] font-medium text-indigo-600 dark:text-indigo-400">
                                          <span>{expanded ? tr('收起详情', 'Hide details') : tr(`查看详情 (${counts[detail]})`, `Details (${counts[detail]})`)}</span>
                                          {expanded ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                                        </span>
                                      )}
                                    </div>
                                    <div className="mt-1 text-base font-semibold tabular-nums text-slate-900 dark:text-slate-100">{row.size || '0B'}</div>
                                    <div className="mt-1 flex flex-wrap items-center justify-between gap-1 text-[11px] text-slate-500">
                                      <span>
                                        {tr(`总数 ${row.total_count} · 活跃 ${row.active}`, `Total ${row.total_count} · Active ${row.active}`)}
                                      </span>
                                      <span className="font-medium text-emerald-700 dark:text-emerald-300">
                                        {tr('可回收：', 'Reclaimable: ')}{row.reclaimable || '0B'}
                                      </span>
                                    </div>
                                  </CardTag>
                                );
                              })}
                            </div>
                          )}
    </>
  );
}
