import { Trash2 } from 'lucide-react';
import { Button, InfoTip } from '../../components/ui';
import { useI18n } from '../../lib/i18n';
import { formatDockerBytes, type InspectResult } from './inspect';
import type { HostInspectState } from './useHostInspect';

/** Sticky summary of the cleanup selection with the cleanup action. */
export function InspectCleanupBar({ inspect, data }: { inspect: HostInspectState; data: InspectResult }) {
  const { tr } = useI18n();
  const { pruneOpts, pruneBusy, pruneTask, selectedContainers, selectedVolumes, cleanupLocked, selectedImagesSummary, clearSelection, handlePrune } = inspect;
  const inspectData = data;
  return (
    <div className="sticky bottom-3 z-10 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-900">
      <div className="space-y-1 text-xs text-slate-600 dark:text-slate-300" aria-live="polite">
        <div className="font-medium">{tr(`已选 ${selectedImagesSummary.count} 个镜像 · ${selectedContainers.length} 个容器 · ${selectedVolumes.length} 个卷`, `${selectedImagesSummary.count} images · ${selectedContainers.length} containers · ${selectedVolumes.length} volumes selected`)}{pruneOpts.build_cache && tr(' · 构建缓存', ' · Build cache')}</div>
        <div className="flex items-center gap-1.5">
          {tr(`镜像与卷预计可回收 ${formatDockerBytes(selectedImagesSummary.uniqueBytes + selectedVolumes.reduce((sum, v) => sum + v.size_bytes, 0))}`, `Estimated image and volume savings: ${formatDockerBytes(selectedImagesSummary.uniqueBytes + selectedVolumes.reduce((sum, v) => sum + v.size_bytes, 0))}`)}
          <InfoTip text={tr('镜像按 ID 去重，实际释放空间取决于共享层；不含容器可写层及构建缓存。', 'Images are counted once per ID; actual savings depend on shared layers. Container writable layers and build cache are excluded.')} />
        </div>
        {inspectData.inspect_error && <div className="text-amber-600">{tr('巡检不完整，请重新巡检后再清理。', 'Inspection is incomplete. Re-inspect before cleanup.')}</div>}
        {pruneTask && <div>{tr('清理任务执行中，完成后自动刷新。', 'Cleanup is running; usage will refresh automatically.')}</div>}
      </div>
      <div className="flex gap-2">
        <Button size="sm" disabled={cleanupLocked} onClick={clearSelection}>{tr('清空选择', 'Clear Selection')}</Button>
        <Button size="sm" variant="danger-outline" loading={pruneBusy || !!pruneTask} disabled={cleanupLocked || (!selectedImagesSummary.count && !selectedContainers.length && !selectedVolumes.length && !pruneOpts.build_cache)} onClick={() => void handlePrune()}>
          <Trash2 className="h-3.5 w-3.5" />{tr('确认清理', 'Review Cleanup')}
        </Button>
      </div>
    </div>
  );
}
