import { Badge, Button, ErrorAlert } from '../../components/UI';
import { useI18n } from '../../lib/i18n';
import { useOpsDrawer } from '../../lib/opsDrawer';
import type { HostInspectState } from './useHostInspect';

/** Results of the last cleanup task on this host. */
export function InspectLastCleanup({ inspect }: { inspect: HostInspectState }) {
  const { tr } = useI18n();
  const { openTask } = useOpsDrawer();
  const { lastCleanup } = inspect;
  const cleanupReasonLabel = (reason: string) => ({
    deleted: tr('已删除', 'Deleted'),
    pruned: tr('未使用缓存已清理', 'Unused cache pruned'),
    referenced: tr('执行时仍被容器引用', 'Still referenced at execution'),
    unsupported_driver: tr('仅支持 local 驱动卷', 'Only local driver volumes are supported'),
    active_or_unknown_state: tr('执行时容器处于活动或未知状态', 'Container was active or its state was unknown'),
    inspection_failed: tr('资源检查失败，未执行删除', 'Inspection failed; deletion was not attempted'),
    reference_check_failed: tr('引用检查失败，未执行删除', 'Reference check failed; deletion was not attempted'),
    remove_failed: tr('删除失败，请查看任务日志', 'Deletion failed; see task logs'),
    prune_failed: tr('缓存清理失败，请查看任务日志', 'Cache cleanup failed; see task logs'),
  } as Record<string, string>)[reason] || reason;
  if (!lastCleanup) return null;
  return (
    <div className="rounded-xl border border-slate-200 p-4 text-xs dark:border-slate-700 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-semibold">{tr('上次清理结果', 'Last Cleanup Results')} · {lastCleanup.results.length > 0 ? tr(`成功 ${lastCleanup.results.filter((r) => r.status === 'removed').length} · 跳过 ${lastCleanup.results.filter((r) => r.status === 'skipped').length} · 失败 ${lastCleanup.results.filter((r) => r.status === 'failed').length}`, `Removed ${lastCleanup.results.filter((r) => r.status === 'removed').length} · Skipped ${lastCleanup.results.filter((r) => r.status === 'skipped').length} · Failed ${lastCleanup.results.filter((r) => r.status === 'failed').length}`) : tr('请查看任务日志获取详情', 'See task logs for details')}</span>
        <Button size="sm" onClick={() => openTask(lastCleanup.id, tr('Docker 清理结果', 'Docker Cleanup Results'))}>{tr('查看任务日志', 'View Task Logs')}</Button>
      </div>
      {lastCleanup.error && <ErrorAlert message={lastCleanup.error} />}
      <ul className="max-h-48 overflow-auto space-y-1.5">
        {lastCleanup.results.map((result, index) => (
          <li key={index} className="flex flex-wrap gap-2 break-all">
            <Badge tone={result.status === 'removed' ? 'green' : result.status === 'skipped' ? 'amber' : 'red'}>{result.status === 'removed' ? tr('成功', 'Removed') : result.status === 'skipped' ? tr('跳过', 'Skipped') : tr('失败', 'Failed')}</Badge>
            <span className="font-mono">{result.target}</span>
            <span className="text-slate-500">{cleanupReasonLabel(result.reason)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
