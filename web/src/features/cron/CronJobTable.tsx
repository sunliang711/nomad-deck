import { Loader2, Play, Trash2 } from 'lucide-react';
import { describeCron } from '../../lib/cron';
import { Button, EmptyState, LoadingState, StatusBadge, Switch } from '../../components/ui';
import { BUILTIN_DESCRIPTIONS } from './cronConstants';
import { formatScheduleTime } from './cronConstants';
import type { CronPageState } from './useCronPage';

/** Scheduled task list with schedule, last run and actions. */
export function CronJobTable({ v }: { v: CronPageState }) {
  const { loading, jobs, togglingId, runningId, openEditDrawer, toggleJob, openRuns, triggerJob, deleteCustomJob, isAdmin, locale, isEn, tr } = v;
  return (
    <div className="bg-white dark:bg-slate-900 rounded-2xl border border-[#e3e8f1] dark:border-slate-800 shadow-[0_3px_12px_rgba(15,23,42,0.03)] overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 px-6 py-4 border-b border-slate-100 dark:border-slate-800">
        <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">{tr('任务计划', 'Schedules')}</h2>
        <span className="text-xs text-slate-500 dark:text-slate-400">{tr('按计划自动运行，也可随时手动触发', 'Runs automatically on schedule, or trigger manually anytime')}</span>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[1040px] table-fixed text-sm">
          <thead className="bg-[#f8faff] dark:bg-slate-950/60 text-xs text-slate-500 dark:text-slate-400 border-b border-slate-200/80 dark:border-slate-800">
            <tr>
              <th className="text-left px-6 py-3 font-medium w-[29%]">{tr('任务', 'Job')}</th>
              <th className="text-left px-4 py-3 font-medium w-[16%]">{tr('计划', 'Schedule')}</th>
              <th className="text-left px-4 py-3 font-medium w-[17%]">{tr('下次执行', 'Next Run')}</th>
              <th className="text-left px-4 py-3 font-medium w-[18%]">{tr('最近一次', 'Last Run')}</th>
              <th className="text-left px-4 py-3 font-medium w-[72px]">{tr('启用', 'Enabled')}</th>
              <th className="text-right px-6 py-3 font-medium w-[220px]">{tr('操作', 'Actions')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {loading && (
              <tr>
                <td colSpan={6}>
                  <LoadingState label={tr('正在加载定时任务...', 'Loading cron jobs...')} />
                </td>
              </tr>
            )}
            {!loading && jobs.length === 0 && (
              <tr>
                <td colSpan={6}>
                  <EmptyState title={tr('暂无定时任务', 'No Cron Jobs')} description={tr('系统启动后将自动初始化内置巡检与维护任务。', 'Built-in health check and maintenance jobs initialize automatically on startup.')} />
                </td>
              </tr>
            )}
            {!loading &&
              jobs.map((j) => {
                const tz = j.effective_timezone || j.timezone || 'UTC';
                const scheduleText = describeCron(j.cron_expr, locale);
                const nextTime = j.enabled && j.next_run_at && !j.next_run_at.startsWith('0001-01-01') ? j.next_run_at : '';
                const builtinDesc = BUILTIN_DESCRIPTIONS[j.job_key];
                const desc = (isEn ? builtinDesc?.en : builtinDesc?.zh) || j.description || (j.is_builtin ? tr('系统内置调度任务', 'Built-in scheduled task') : tr('管理员自定义定时任务', 'Custom scheduled task'));
                const isRunning = runningId === j.id;
                const lastSummary = j.last_summary || '—';
                return (
                  <tr key={j.id} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/30 transition-colors">
                    <td className="px-6 py-4 align-middle">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">{j.name}</span>
                        {!j.is_builtin && (
                          <span className="shrink-0 text-[10px] px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300">
                            {tr('自定义', 'Custom')}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 leading-relaxed line-clamp-2" title={desc}>
                        {desc}
                      </p>
                    </td>
                    <td className="px-4 py-4 align-middle">
                      {scheduleText && (
                        <div className="text-xs text-slate-700 dark:text-slate-200">{scheduleText}</div>
                      )}
                      <code className="mt-1 inline-block font-mono text-[11px] bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 px-1.5 py-0.5 rounded">
                        {j.cron_expr}
                      </code>
                      {typeof j.config?.abnormal_interval === 'string' && j.config.abnormal_interval && (
                        <div className="mt-1">
                          {j.abnormal ? (
                            <span className="inline-flex items-center rounded bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-500/15 dark:text-amber-300">
                              {tr(`异常加速 · 每 ${j.config.abnormal_interval}`, `Abnormal · every ${j.config.abnormal_interval}`)}
                            </span>
                          ) : (
                            <span className="text-[11px] text-slate-400">
                              {tr(`异常间隔：${j.config.abnormal_interval}`, `On abnormal: ${j.config.abnormal_interval}`)}
                            </span>
                          )}
                        </div>
                      )}
                      <div className="text-[11px] text-slate-400 mt-1 truncate">{tz}</div>
                    </td>
                    <td className="px-4 py-4 align-middle text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap tabular-nums">
                      {nextTime ? formatScheduleTime(nextTime, tz, locale) : <span className="text-slate-400">—</span>}
                    </td>
                    <td className="px-4 py-4 align-middle text-xs min-w-0">
                      {!j.last_status ? (
                        <span className="text-slate-400">—</span>
                      ) : (
                        <div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <StatusBadge value={j.last_status} />
                            <span className="text-[11px] text-slate-500 dark:text-slate-400 whitespace-nowrap tabular-nums">
                              {formatScheduleTime(j.last_run_at, tz, locale)}
                            </span>
                          </div>
                          <p className="mt-1.5 text-xs text-slate-600 dark:text-slate-300 truncate" title={lastSummary}>
                            {lastSummary}
                          </p>
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-4 align-middle">
                      <Switch
                        checked={Boolean(j.enabled)}
                        disabled={!isAdmin || togglingId === j.id}
                        label={`${j.name} · ${j.enabled ? tr('停用', 'Disable') : tr('启用', 'Enable')}`}
                        onChange={(next) => void toggleJob(j, next)}
                      />
                    </td>
                    <td className="px-6 py-4 align-middle text-right whitespace-nowrap">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        {isAdmin && (
                          <>
                            <Button
                              size="sm"
                              variant="secondary"
                              disabled={Boolean(runningId)}
                              onClick={() => void triggerJob(j)}
                            >
                              {isRunning ? <Loader2 className="w-3 h-3 animate-spin" /> : <Play className="w-3 h-3 text-indigo-600 dark:text-indigo-400" />}
                              <span>{isRunning ? tr('执行中', 'Running') : tr('立即执行', 'Run Now')}</span>
                            </Button>
                            <Button size="sm" onClick={() => openEditDrawer(j)}>
                              {tr('编辑', 'Edit')}
                            </Button>
                          </>
                        )}
                        <Button size="sm" onClick={() => openRuns(j)}>
                          {tr('记录', 'History')}
                        </Button>
                        {isAdmin && !j.is_builtin && (
                          <Button
                            size="sm"
                            variant="danger-outline"
                            aria-label={tr(`删除 ${j.name}`, `Delete ${j.name}`)}
                            onClick={() => void deleteCustomJob(j)}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
