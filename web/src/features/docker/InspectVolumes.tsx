import { ChevronUp, Database, Download, Upload } from 'lucide-react';
import { Badge, Button, InfoTip } from '../../components/ui';
import { useI18n } from '../../lib/i18n';
import { formatDockerBytes, isVolumeSelectable, volumeLinksHint, type InspectResult } from './inspect';
import type { HostInspectState } from './useHostInspect';

/** Local volumes with cleanup, export and import. */
export function InspectVolumes({ inspect, data, isAdmin }: { inspect: HostInspectState; data: InspectResult; isAdmin: boolean }) {
  const { locale, tr } = useI18n();
  const { setDiskDetail, selectedVolumeNames, setSelectedVolumeNames, setExportVolumeTarget, setImportVolumeTarget, runningVolumeContainers, inspectVolumes, cleanupLocked, volumeSummary, dfLocalVolumesRow } = inspect;
  const inspectData = data;
  return (
    <div id="docker-local-volumes-details" className="rounded-xl border border-indigo-200/80 bg-indigo-50/20 p-3.5 dark:border-indigo-500/30 dark:bg-indigo-950/15 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="inline-flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-100">
            <Database className="h-3.5 w-3.5 text-indigo-500" />
            <span>{tr('Local Volumes 空间详情', 'Local Volumes Breakdown')}</span>
          </span>
          <Badge tone="neutral">{tr(`${volumeSummary.count} 个卷`, `${volumeSummary.count} volume(s)`)}</Badge>
          {volumeSummary.unlinkedCount > 0 && (
            <Badge tone="amber">
              {tr(`未关联容器 ${volumeSummary.unlinkedCount} 个`, `${volumeSummary.unlinkedCount} unlinked`)}
            </Badge>
          )}
          <span className="font-mono font-semibold text-indigo-700 dark:text-indigo-300">
            {tr('总大小：', 'Total: ')}
            {inspectData.total_volumes_size || formatDockerBytes(volumeSummary.totalBytes)}
          </span>
        </div>
        <div className="flex items-center gap-2">
          {isAdmin && (
            <Button
              size="sm"
              disabled={cleanupLocked}
              onClick={() =>
                setImportVolumeTarget({
                  name: '',
                  allowEditName: true,
                  nonEmpty: false,
                  runningContainers: [],
                })
              }
            >
              <Upload className="h-3 w-3" />
              <span>{tr('导入为新卷', 'Import New Volume')}</span>
            </Button>
          )}
          <button
            type="button"
            onClick={() => setDiskDetail(null)}
            className="inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
          >
            <span>{tr('收起', 'Collapse')}</span>
            <ChevronUp className="h-3 w-3" />
          </button>
        </div>
      </div>

      <p className="text-xs text-amber-700 dark:text-amber-300">{tr('未关联的卷仍可能保存业务数据。卷需逐个选择，删除前验证当前账号密码，删除后不可恢复。', 'Unlinked volumes may retain business data. Select volumes individually; deletion requires your current account password and cannot be undone.')}</p>
      {inspectVolumes.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-200 bg-white/70 p-3 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-950/40">
          {tr('当前宿主机没有任何 Docker Local Volume。', 'No Docker local volumes found on this host.')}
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-950/60">
          <div className="max-h-72 overflow-y-auto">
            <table className="w-full min-w-[640px] text-left text-xs">
              <thead className="sticky top-0 bg-slate-50/95 dark:bg-slate-950/95">
                <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-800">
                  {isAdmin && <th className="w-10 px-3 py-2">{tr('选择', 'Select')}</th>}
                  <th className="px-3 py-2">{tr('Volume 名称', 'Volume Name')}</th>
                  <th className="px-3 py-2">{tr('驱动 / 挂载路径', 'Driver / Mountpoint')}</th>
                  <th className="px-3 py-2">{tr('容器关联 (Links)', 'Links')}</th>
                  <th className="px-3 py-2">{tr('是否可清理', 'Cleanable')}</th>
                  <th className="px-3 py-2 text-right">{tr('大小', 'Size')}</th>
                  {isAdmin && <th className="px-3 py-2 text-right">{tr('导入导出', 'Transfer')}</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {inspectVolumes.map((vol) => {
                  const isLocalVol = vol.driver === 'local';
                  const activeVolContainers = runningVolumeContainers(vol.linked_containers);
                  return (
                    <tr key={vol.name}>
                      {isAdmin && <td className="px-3 py-2"><input type="checkbox" aria-label={tr(`选择数据卷 ${vol.name}`, `Select volume ${vol.name}`)} checked={selectedVolumeNames.has(vol.name)} disabled={cleanupLocked || !isVolumeSelectable(vol)} onChange={(e) => setSelectedVolumeNames((cur) => { const next = new Set(cur); if (e.target.checked) next.add(vol.name); else next.delete(vol.name); return next; })} /></td>}
                      <td className="px-3 py-2 font-mono text-slate-800 dark:text-slate-200 break-all max-w-[260px]">
                        {vol.name}
                      </td>
                      <td className="px-3 py-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge tone="neutral">{vol.driver || tr('未知', 'Unknown')}</Badge>
                          {vol.mountpoint && (
                            <span
                              className="truncate max-w-[260px] font-mono text-[11px] text-slate-500"
                              title={vol.mountpoint}
                            >
                              {vol.mountpoint}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        {!vol.links_known ? <Badge tone="neutral">{tr('未知', 'Unknown')}</Badge> : vol.links > 0 ? (
                          <Badge tone="blue">{tr(`已关联 ${vol.links} 个容器`, `${vol.links} linked`)}</Badge>
                        ) : (
                          <Badge tone="amber">{tr('未关联 (0)', 'Unlinked (0)')}</Badge>
                        )}
                        <InfoTip text={volumeLinksHint(vol, locale)} multiline />
                      </td>
                      <td className="px-3 py-2">
                        <Badge tone={!inspectData.inspect_error && isVolumeSelectable(vol) ? 'amber' : 'neutral'}>{inspectData.inspect_error || !vol.links_known ? tr('无法判断', 'Unknown') : isVolumeSelectable(vol) ? tr('需密码确认', 'Password required') : tr('不可清理', 'No')}</Badge>
                        <div className="mt-1 text-[11px] text-slate-500">{!vol.links_known ? tr('容器引用采集不完整', 'Reference data is incomplete') : vol.links > 0 ? tr('仍被容器引用，含停止容器', 'Referenced by containers, including stopped ones') : vol.driver !== 'local' ? tr('仅支持 local 驱动卷', 'Only local driver volumes are supported') : tr('未关联容器；请确认数据不再需要', 'Unlinked; confirm data is no longer needed')}</div>
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-800 dark:text-slate-200 whitespace-nowrap">
                        {vol.size || '-'}
                      </td>
                      {isAdmin && (
                        <td className="px-3 py-2 text-right whitespace-nowrap">
                          {isLocalVol ? (
                            <div className="inline-flex items-center justify-end gap-1">
                              <Button
                                size="sm"
                                disabled={cleanupLocked}
                                onClick={() =>
                                  setExportVolumeTarget({
                                    name: vol.name,
                                    mountpoint: vol.mountpoint,
                                    size: vol.size,
                                    runningContainers: activeVolContainers,
                                  })
                                }
                              >
                                <Download className="h-3 w-3" />
                                <span>{tr('导出', 'Export')}</span>
                              </Button>
                              <Button
                                size="sm"
                                disabled={cleanupLocked}
                                onClick={() =>
                                  setImportVolumeTarget({
                                    name: vol.name,
                                    allowEditName: false,
                                    mountpoint: vol.mountpoint,
                                    nonEmpty: (vol.size_bytes || 0) > 0,
                                    runningContainers: activeVolContainers,
                                  })
                                }
                              >
                                <Upload className="h-3 w-3" />
                                <span>{tr('导入', 'Import')}</span>
                              </Button>
                            </div>
                          ) : (
                            <span className="text-[11px] text-slate-400">{tr('仅支持 local', 'local only')}</span>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
              <tfoot className="border-t border-slate-200 bg-slate-50/90 font-medium dark:border-slate-800 dark:bg-slate-900/80">
                <tr>
                  <td colSpan={isAdmin ? 5 : 4} className="px-3 py-2 text-slate-600 dark:text-slate-300">
                    {tr(`合计 ${volumeSummary.count} 个 Local Volume`, `Total ${volumeSummary.count} local volume(s)`)}
                    {dfLocalVolumesRow?.reclaimable
                      ? ` · ${tr('可回收：', 'Reclaimable: ')}${dfLocalVolumesRow.reclaimable}`
                      : ''}
                  </td>
                  <td colSpan={isAdmin ? 2 : 1} className="px-3 py-2 text-right font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                    {tr('总大小：', 'Total: ')}
                    {inspectData.total_volumes_size || formatDockerBytes(volumeSummary.totalBytes)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
