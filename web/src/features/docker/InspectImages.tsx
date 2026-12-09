import { Search } from 'lucide-react';
import { Badge } from '../../components/UI';
import { useI18n } from '../../lib/i18n';
import { formatDockerBytes, imageTargetRef, imageUsageStatus, isImageCleanupSelectable, type InspectResult, type ImageUsageKind } from './inspect';
import type { HostInspectState } from './useHostInspect';

/** Local image list with selective cleanup. */
export function InspectImages({ inspect, data, isAdmin }: { inspect: HostInspectState; data: InspectResult; isAdmin: boolean }) {
  const { tr } = useI18n();
  const { selectedImageRefs, imageFilter, setImageFilter, imageQuery, setImageQuery, inspectImages, selectedContainers, cleanupLocked, imageSelectable, allImagesSummary, danglingImages, cleanableImages, visibleImages, visibleSelectableRefs, allVisibleSelectableChecked, toggleImageRef, toggleAllVisibleImages } = inspect;
  const inspectData = data;
  const renderImageUsageBadge = (usage: ImageUsageKind) => {
    switch (usage) {
      case 'running': return <Badge tone="neutral">{tr('使用中', 'In use')}</Badge>;
      case 'stopped': return <Badge tone="amber">{tr('停止容器引用', 'Stopped ref.')}</Badge>;
      case 'dangling': return <Badge tone="amber">{tr('悬空', 'Dangling')}</Badge>;
      case 'unused': return <Badge tone="neutral">{tr('未使用', 'Unused')}</Badge>;
    }
  };
  return (
    <div id="docker-images-details" className="min-w-0 rounded-xl border border-indigo-200/80 bg-indigo-50/20 p-3.5 dark:border-indigo-500/30 dark:bg-indigo-950/15 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          {tr(`本地镜像清单（${inspectImages.length}）`, `Local Images (${inspectImages.length})`)}
        </div>
        <span className="font-mono text-xs text-slate-600 dark:text-slate-300">
          {tr('总大小：', 'Total: ')}
          {inspectData.total_images_size || formatDockerBytes(allImagesSummary.uniqueBytes)}
        </span>
      </div>
      {/* Interactive Image List for Selective Prune */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap gap-1.5" role="group" aria-label={tr('筛选镜像状态', 'Filter by image status')}>
            {(
              [
                { id: 'cleanable', label: tr(`可清理 (${cleanableImages.length})`, `Cleanable (${cleanableImages.length})`) },
                { id: 'all', label: tr(`全部 (${inspectImages.length})`, `All (${inspectImages.length})`) },
                { id: 'dangling', label: tr(`悬空 (${danglingImages.length})`, `Dangling (${danglingImages.length})`) },
              ] as const
            ).map((filter) => (
              <button
                key={filter.id}
                type="button"
                aria-pressed={imageFilter === filter.id}
                onClick={() => setImageFilter(filter.id)}
                className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                  imageFilter === filter.id
                    ? 'border-indigo-600 bg-indigo-600 text-white'
                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800'
                }`}
              >
                {filter.label}
              </button>
            ))}
          </div>
          <div className="relative w-full sm:w-48">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={imageQuery}
              onChange={(e) => setImageQuery(e.target.value)}
              aria-label={tr('按仓库、标签或 ID 搜索镜像', 'Search by repository, tag, or image ID')}
              placeholder={tr('搜索仓库 / 标签 / ID', 'Search repo / tag / ID')}
              className="w-full rounded-lg border border-slate-200 bg-white py-1.5 pl-7 pr-2 text-xs text-slate-700 focus:border-indigo-400 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            />
          </div>
        </div>

        {visibleImages.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-200 px-3 py-4 text-center text-xs text-slate-600 dark:border-slate-700 dark:text-slate-400">
            {imageFilter === 'cleanable' && !imageQuery.trim()
              ? tr('当前没有可清理的镜像', 'No cleanable images')
              : tr('没有符合条件的镜像', 'No matching images')}
          </div>
        ) : (
          <div className="max-h-[420px] overflow-auto rounded-lg border border-slate-200 dark:border-slate-800">
            <table className="w-full min-w-[680px] table-fixed text-left text-xs">
              <thead className="sticky top-0 z-10 bg-slate-50 text-slate-600 dark:bg-slate-900 dark:text-slate-400">
                <tr>
                  {isAdmin && <th scope="col" className="w-8 px-2 py-2 sm:w-10 sm:px-3">
                    <input
                      type="checkbox"
                      aria-label={tr('勾选当前列表的可清理镜像', 'Select cleanable images in the current list')}
                      checked={allVisibleSelectableChecked}
                      disabled={cleanupLocked || visibleSelectableRefs.length === 0}
                      onChange={(e) => toggleAllVisibleImages(e.target.checked)}
                    />
                  </th>}
                  <th scope="col" className="px-2 py-2 font-medium">{tr('镜像 / 标签', 'Image / tag')}</th>
                  <th scope="col" className="w-20 px-1 py-2 font-medium sm:w-32 sm:px-2">{tr('状态', 'Status')}</th>
                  <th scope="col" className="w-32 px-2 py-2 font-medium">{tr('是否可清理', 'Cleanable')}</th>
                  <th scope="col" className="w-16 px-2 py-2 text-right font-medium sm:w-24 sm:px-3">{tr('大小', 'Size')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {visibleImages.map((img, idx) => {
                  const ref = imageTargetRef(img);
                  const usage = imageUsageStatus(img);
                  const selectable = !inspectData.inspect_error && isImageCleanupSelectable(img, selectedContainers) && Boolean(ref);
                  const checked = selectable && selectedImageRefs.has(ref);
                  const disabledHint = usage === 'running'
                    ? tr('正在被运行容器使用', 'Referenced by a running container')
                    : usage === 'stopped' && !imageSelectable(img)
                      ? tr('被已停止容器引用，请先选择所有引用它的停止容器', 'Referenced by a stopped container. Select all stopped containers referencing it first.')
                      : undefined;
                  const containers = [...(img.running_containers || []), ...(img.stopped_containers || [])];
                  return (
                    <tr key={`${ref || img.id}-${idx}`} className={checked ? 'bg-indigo-50/60 dark:bg-indigo-500/10' : undefined}>
                      {isAdmin && <td className="px-2 py-2 align-top sm:px-3">
                        <input
                          type="checkbox"
                          aria-label={tr(`选择镜像 ${ref || img.id}`, `Select image ${ref || img.id}`)}
                          checked={checked}
                          disabled={cleanupLocked || !selectable}
                          title={disabledHint}
                          onChange={(e) => toggleImageRef(ref, e.target.checked)}
                        />
                      </td>}
                      <td className="px-2 py-2 align-top">
                        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 [&>span]:min-w-0">
                          <span className="break-all font-mono text-slate-800 dark:text-slate-200">{img.repository}</span>
                          <Badge tone={img.tag === '<none>' ? 'amber' : 'neutral'}>
                            <span className="min-w-0 break-all whitespace-normal">{img.tag}</span>
                          </Badge>
                        </div>
                        <details className="mt-1 text-[11px] text-slate-600 dark:text-slate-400">
                          <summary className="w-fit cursor-pointer rounded-sm" aria-label={tr(`查看镜像 ${ref || img.id} 的详情`, `Details for image ${ref || img.id}`)}>
                            {tr('详情', 'Details')}
                          </summary>
                          <dl className="mt-1.5 space-y-1 break-words">
                            <div><dt className="inline">{tr('镜像 ID', 'Image ID')} · </dt><dd className="inline break-all font-mono">{img.id}</dd></div>
                            <div><dt className="inline">{tr('创建时间', 'Created')} · </dt><dd className="inline">{img.created}</dd></div>
                            {containers.length > 0 && (
                              <div><dt className="inline">{tr('引用容器', 'Containers')} · </dt><dd className="inline break-all">{containers.join(', ')}</dd></div>
                            )}
                          </dl>
                        </details>
                      </td>
                      <td className="px-1 py-2 align-top sm:px-2">
                        {renderImageUsageBadge(usage)}
                      </td>
                      <td className="px-2 py-2 align-top">
                        <Badge tone={selectable ? 'green' : 'neutral'}>{inspectData.inspect_error ? tr('无法判断', 'Unknown') : selectable ? tr('可清理', 'Yes') : tr('不可清理', 'No')}</Badge>
                        {!selectable && <div className="mt-1 text-[11px] text-slate-500">{disabledHint || tr('引用状态未知', 'Unknown references')}</div>}
                      </td>
                      <td className="whitespace-nowrap px-2 py-2 text-right align-top font-mono tabular-nums text-slate-700 sm:px-3 dark:text-slate-300">
                        {img.size}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
