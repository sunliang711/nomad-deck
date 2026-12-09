import { useI18n } from '../../lib/i18n';
import type { HostInspectState } from './useHostInspect';

/** Build cache usage and its cleanup option. */
export function InspectBuildCache({ inspect, isAdmin }: { inspect: HostInspectState; isAdmin: boolean }) {
  const { tr } = useI18n();
  const { pruneOpts, setPruneOpts, cleanupLocked, dfBuildCacheRow } = inspect;
  return (
    <div id="docker-build-cache-details" className="rounded-xl border border-indigo-200/80 bg-indigo-50/20 p-3.5 text-xs dark:border-indigo-500/30 dark:bg-indigo-950/15 space-y-2.5">
      <div className="font-semibold text-slate-900 dark:text-slate-100">{tr('构建缓存', 'Build Cache')}</div>
      <div>{tr(`占用 ${dfBuildCacheRow?.size || '0B'} · 可回收 ${dfBuildCacheRow?.reclaimable || '0B'}`, `${dfBuildCacheRow?.size || '0B'} used · ${dfBuildCacheRow?.reclaimable || '0B'} reclaimable`)}</div>
      <p className="text-slate-500">{tr('仅清理未使用的构建缓存，后续构建可能需要重新下载或重新构建。', 'Only unused build cache is removed; subsequent builds may need to download or rebuild layers.')}</p>
      {isAdmin && <label className="inline-flex items-center gap-2"><input type="checkbox" aria-label={tr('清理未使用的构建缓存', 'Clean unused build cache')} checked={pruneOpts.build_cache} disabled={cleanupLocked || !(Number.parseFloat(dfBuildCacheRow?.reclaimable || '') > 0)} onChange={(e) => setPruneOpts({ build_cache: e.target.checked })} />{tr('选择清理构建缓存', 'Select build cache cleanup')}</label>}
    </div>
  );
}
