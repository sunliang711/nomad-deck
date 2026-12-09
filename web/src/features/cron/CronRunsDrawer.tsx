import { RefreshCw } from 'lucide-react';
import { Drawer } from '../../components/Drawer';
import { Button, EmptyState, ErrorAlert, LoadingState, StatusBadge } from '../../components/ui';
import { BUILTIN_DESCRIPTIONS } from './cronConstants';
import { formatScheduleTime } from './cronConstants';
import { formatDurationMs } from './cronConstants';
import type { CronPageState } from './useCronPage';

/** Paginated run history of a task. */
export function CronRunsDrawer({ v }: { v: CronPageState }) {
  const { runsJob, runs, runsPage, setRunsPage, runsTotal, runsFailedOnly, setRunsFailedOnly, runsLoading, runsError, loadRuns, closeRuns, totalPages, locale, isEn, tr, openTask } = v;
  return (
    <>
          {runsJob && (
            <Drawer
              title={tr(`${runsJob.name} · 执行记录`, `${runsJob.name} · Run History`)}
              subtitle={(isEn ? BUILTIN_DESCRIPTIONS[runsJob.job_key]?.en : BUILTIN_DESCRIPTIONS[runsJob.job_key]?.zh) || runsJob.description || runsJob.cron_expr}
              onClose={closeRuns}
              width="xl"
              headerExtra={
                <div className="flex items-center gap-2">
                  <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={runsFailedOnly}
                      onChange={(e) => {
                        const next = e.target.checked;
                        setRunsFailedOnly(next);
                        setRunsPage(1);
                        void loadRuns(runsJob, 1, next);
                      }}
                    />
                    <span>{tr('仅看异常', 'Failures only')}</span>
                  </label>
                  <Button size="sm" onClick={() => void loadRuns(runsJob, runsPage, runsFailedOnly)} disabled={runsLoading}>
                    <RefreshCw className={`w-3.5 h-3.5 ${runsLoading ? 'animate-spin' : ''}`} />
                    <span>{tr('刷新', 'Refresh')}</span>
                  </Button>
                </div>
              }
              footer={
                <div className="flex items-center justify-between gap-2 w-full text-xs">
                  <span className="text-slate-500 dark:text-slate-400">
                    {tr(`第 ${runsPage} / ${totalPages} 页 · 共 ${runsTotal} 条`, `Page ${runsPage} / ${totalPages} · ${runsTotal} total`)}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <Button
                      size="sm"
                      disabled={runsLoading || runsPage <= 1}
                      onClick={() => void loadRuns(runsJob, runsPage - 1, runsFailedOnly)}
                    >
                      {tr('上一页', 'Prev')}
                    </Button>
                    <Button
                      size="sm"
                      disabled={runsLoading || runsPage >= totalPages}
                      onClick={() => void loadRuns(runsJob, runsPage + 1, runsFailedOnly)}
                    >
                      {tr('下一页', 'Next')}
                    </Button>
                  </div>
                </div>
              }
            >
              {runsLoading ? (
                <LoadingState label={tr('正在加载执行记录…', 'Loading run history...')} />
              ) : runsError ? (
                <ErrorAlert message={runsError} />
              ) : runs.length === 0 ? (
                <EmptyState
                  title={runsFailedOnly ? tr('没有异常执行记录', 'No Failed Runs') : tr('暂无执行记录', 'No Run History')}
                  description={runsFailedOnly ? tr('当前筛选条件下没有失败或超时记录。', 'No failed or timed-out runs match this filter.') : tr('该任务尚未产生历史运行记录。', 'No executions recorded for this job yet.')}
                />
              ) : (
                <div className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                  {runs.map((r) => {
                    const dur = formatDurationMs(r.duration_ms, r.started_at, r.finished_at);
                    const tz = runsJob.effective_timezone || runsJob.timezone || 'UTC';
                    return (
                      <article key={r.id} className="py-4 first:pt-0 space-y-2">
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <StatusBadge value={r.status} />
                          <time className="text-slate-500 dark:text-slate-400 tabular-nums" dateTime={r.started_at}>
                            {formatScheduleTime(r.started_at, tz, locale)}
                          </time>
                          <span className="text-slate-400">
                            {r.trigger_type === 'manual' ? tr('手动触发', 'Manual') : tr('自动调度', 'Scheduled')}
                          </span>
                          {dur && <span className="font-mono text-slate-400 tabular-nums">{dur}</span>}
                        </div>
                        <p className="text-[13px] text-slate-700 dark:text-slate-200 leading-relaxed break-words">
                          {r.summary || '—'}
                        </p>
                        {r.detail_log && (
                          <details className="text-xs">
                            <summary className="cursor-pointer text-indigo-600 dark:text-indigo-400 hover:underline">{tr('详情', 'Details')}</summary>
                            <pre className="mt-1.5 max-h-48 overflow-auto rounded-lg bg-slate-100 dark:bg-slate-950 p-2.5 font-mono text-[11px] text-slate-700 dark:text-slate-300 whitespace-pre-wrap break-all">
                              {r.detail_log}
                            </pre>
                          </details>
                        )}
                        {r.operation_task_id && (
                          <div className="pt-1">
                            <Button size="sm" onClick={() => openTask(r.operation_task_id, `${runsJob.name} (${r.operation_task_id})`)}>
                              {tr('查看关联运维任务日志', 'View Linked Task Logs')}
                            </Button>
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}
            </Drawer>
          )}
    </>
  );
}
