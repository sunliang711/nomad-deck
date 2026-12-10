import { Activity, ArrowDown, ArrowUp, ArrowUpDown, CircleStop, FilePlus2, Pencil, Play, Sparkles, Trash2 } from 'lucide-react';
import { jobLifecycle } from '../../api/jobs.ts';
import { fmtUnixNanoTime } from '../../lib/api';
import { isJobStopped, jobSelectionKey, toggleAllVisibleJobs } from '../../lib/jobSelection';
import type { JobSortField, JobSortState } from '../../lib/jobSorting';
import { Badge, Button, Card, EmptyState, StatusBadge } from '../../components/ui';
import { driverTone } from './useJobCenterPage';
import type { JobCenterPageState } from './useJobCenterPage';

function SortableHeader({
  label,
  field,
  sortState,
  onToggle,
}: {
  label: string;
  field: JobSortField;
  sortState: JobSortState;
  onToggle: (field: JobSortField) => void;
}) {
  const active = sortState.field === field;
  return (
    <th
      className="py-2.5 pr-4 font-medium"
      aria-sort={active ? (sortState.direction === 'asc' ? 'ascending' : 'descending') : 'none'}
    >
      <button
        type="button"
        onClick={() => onToggle(field)}
        className={`inline-flex items-center gap-1 transition hover:text-slate-800 dark:hover:text-slate-200 ${
          active ? 'text-indigo-600 dark:text-indigo-400' : ''
        }`}
      >
        <span>{label}</span>
        {active ? (
          sortState.direction === 'asc' ? (
            <ArrowUp className="h-3 w-3" />
          ) : (
            <ArrowDown className="h-3 w-3" />
          )
        ) : (
          <ArrowUpDown className="h-3 w-3 opacity-45" />
        )}
      </button>
    </th>
  );
}

/** Job list with selection, batch and per-job actions. */
export function JobListTable({ v }: { v: JobCenterPageState }) {
  const { clusterId, jobs, statusFilter, setStatusFilter, searchQuery, setSearchQuery, sortState, toggleSort, setSelectedJobKeys, batchPurging, setErr, toast, askConfirm, updatePageTab, setInspectingJob, effectiveBuilderNamespace, loadJobs, loadJobForEdit, jobStats, filteredJobs, selectedKeySet, selectedPartitions, allVisibleSelected, selectAllRef, handleBatchPurge, startFreshDraft, isAdmin, isEditingJob, locale, tr } = v;
  return (
    <Card
      title={tr(`运行态 Jobs (${filteredJobs.length})`, `Runtime Jobs (${filteredJobs.length})`)}
      description={tr('点击任意 Job 名称或「运行态」可直接查看副本状态、实时日志、资源监控、文件浏览器与 Web 终端', 'Click any job name or "Runtime" to inspect allocations, live logs, metrics, files, and Web Exec')}
      actions={
        isAdmin && selectedPartitions.selected.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-slate-500 dark:text-slate-400">
              {selectedPartitions.active.length > 0
                ? tr(
                    `已选 ${selectedPartitions.selected.length} 项（含 ${selectedPartitions.active.length} 个未停止）`,
                    `${selectedPartitions.selected.length} selected (${selectedPartitions.active.length} active)`,
                  )
                : tr(`已选 ${selectedPartitions.selected.length} 项`, `${selectedPartitions.selected.length} selected`)}
            </span>
            <Button
              size="sm"
              variant="ghost"
              disabled={batchPurging}
              onClick={() => setSelectedJobKeys([])}
            >
              <span>{tr('取消选择', 'Clear')}</span>
            </Button>
            <Button
              size="sm"
              variant="danger"
              loading={batchPurging}
              onClick={() => void handleBatchPurge()}
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>{tr(`批量删除 (${selectedPartitions.selected.length})`, `Purge (${selectedPartitions.selected.length})`)}</span>
            </Button>
          </div>
        ) : undefined
      }
    >
      {jobs.length === 0 ? (
        <EmptyState
          title={tr('当前命名空间暂无运行中的 Job', 'No jobs in this namespace')}
          description={tr('内置 Nginx、PostgreSQL + Vault、Redis + Vault 等开箱蓝图，一键即可可视化编排并提交运行。', 'Built-in blueprints like Nginx, PostgreSQL + Vault, and Redis + Vault are ready for one-click visual composition.')}
          action={
            isAdmin ? (
              <div className="flex flex-wrap justify-center gap-2">
                <Button size="sm" variant="primary" onClick={startFreshDraft}>
                  <FilePlus2 className="h-3.5 w-3.5" />
                  <span>{tr('可视化新建任务', 'New Visual Job')}</span>
                </Button>
                <Button size="sm" onClick={() => updatePageTab('templates')}>
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>{tr('浏览场景蓝图', 'Browse Blueprints')}</span>
                </Button>
              </div>
            ) : undefined
          }
        />
      ) : filteredJobs.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-3 py-8 text-center">
          <div className="text-xs text-slate-500 dark:text-slate-400">
            {statusFilter === 'running' && !searchQuery.trim()
              ? tr(
                  `当前没有运行中的任务（本命名空间共 ${jobStats.total} 个：${jobStats.pending} 个等待中、${jobStats.stopped} 个已停止）`,
                  `No running jobs right now (${jobStats.total} total in namespace: ${jobStats.pending} pending, ${jobStats.stopped} stopped)`,
                )
              : tr('没有符合筛选条件的任务', 'No jobs match the current filter')}
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            {statusFilter !== 'all' && (
              <Button size="sm" onClick={() => setStatusFilter('all')}>
                <span>{tr(`查看全部 (${jobStats.total})`, `Show All (${jobStats.total})`)}</span>
              </Button>
            )}
            {statusFilter !== 'pending' && jobStats.pending > 0 && (
              <Button size="sm" onClick={() => setStatusFilter('pending')}>
                <span>{tr(`查看等待中 (${jobStats.pending})`, `Show Pending (${jobStats.pending})`)}</span>
              </Button>
            )}
            {searchQuery.trim() && (
              <Button size="sm" variant="ghost" onClick={() => setSearchQuery('')}>
                <span>{tr('清空搜索', 'Clear Search')}</span>
              </Button>
            )}
          </div>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] text-left text-xs whitespace-nowrap">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-800 dark:text-slate-400">
                {isAdmin && (
                  <th className="w-9 py-2.5 pr-3">
                    <input
                      ref={selectAllRef}
                      type="checkbox"
                      className="block cursor-pointer"
                      disabled={batchPurging}
                      aria-label={tr('全选当前筛选结果中的 Job', 'Select all visible jobs')}
                      title={tr('全选当前筛选结果', 'Select all visible jobs')}
                      checked={allVisibleSelected}
                      onChange={(e) =>
                        setSelectedJobKeys((prev) =>
                          toggleAllVisibleJobs(prev, filteredJobs, e.target.checked, effectiveBuilderNamespace),
                        )
                      }
                    />
                  </th>
                )}
                <SortableHeader label={tr('Job 名称', 'Job Name')} field="id" sortState={sortState} onToggle={toggleSort} />
                <SortableHeader label={tr('运行状态', 'Status')} field="status" sortState={sortState} onToggle={toggleSort} />
                <SortableHeader label={tr('类型', 'Type')} field="type" sortState={sortState} onToggle={toggleSort} />
                <SortableHeader label={tr('驱动', 'Driver')} field="driver" sortState={sortState} onToggle={toggleSort} />
                <SortableHeader label={tr('命名空间', 'Namespace')} field="namespace" sortState={sortState} onToggle={toggleSort} />
                <SortableHeader label={tr('更新时间', 'Updated')} field="updated" sortState={sortState} onToggle={toggleSort} />
                <th className="py-2.5 text-right font-medium">{tr('操作', 'Actions')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
              {filteredJobs.map((j) => {
                const jobNs = j.namespace || effectiveBuilderNamespace;
                const rowKey = jobSelectionKey(j, effectiveBuilderNamespace);
                const isRowSelected = selectedKeySet.has(rowKey);
                const isEditing = isEditingJob(clusterId, jobNs, j.id);
                const jobStopped = isJobStopped(j);
                const drivers: string[] = Array.isArray(j.drivers) ? j.drivers : [];
                return (
                  <tr
                    key={rowKey}
                    className={`hover:bg-slate-50/70 dark:hover:bg-slate-800/30 ${
                      isRowSelected ? 'bg-indigo-50/40 dark:bg-indigo-500/10' : ''
                    }`}
                  >
                    {isAdmin && (
                      <td className="py-3 pr-3">
                        <input
                          type="checkbox"
                          className="block cursor-pointer"
                          disabled={batchPurging}
                          aria-label={tr(`选择 Job ${j.id}`, `Select Job ${j.id}`)}
                          checked={isRowSelected}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setSelectedJobKeys((prev) =>
                              checked
                                ? prev.includes(rowKey)
                                  ? prev
                                  : [...prev, rowKey]
                                : prev.filter((k) => k !== rowKey),
                            );
                          }}
                        />
                      </td>
                    )}
                    <td className="py-3 pr-4">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setInspectingJob({ ...j, namespace: jobNs })}
                          title={tr('查看 Allocations、实时日志与终端', 'Inspect Allocations, live logs, and terminal')}
                          className="font-mono text-[13px] font-semibold text-slate-900 hover:text-indigo-600 hover:underline dark:text-slate-100 dark:hover:text-indigo-400 text-left"
                        >
                          {j.id}
                        </button>
                        {isEditing && <Badge tone="blue">{tr('编排中', 'Editing')}</Badge>}
                      </div>
                    </td>
                    <td className="py-3 pr-4">
                      <StatusBadge value={j.stop ? 'stopped' : j.status} />
                    </td>
                    <td className="py-3 pr-4 text-slate-600 dark:text-slate-300">{j.type || 'service'}</td>
                    <td className="py-3 pr-4">
                      {drivers.length > 0 ? (
                        <div className="flex flex-wrap items-center gap-1">
                          {drivers.map((d) => (
                            <Badge key={d} tone={driverTone(d)}>
                              <span className="font-mono">{d}</span>
                            </Badge>
                          ))}
                        </div>
                      ) : (
                        <span className="text-slate-400 dark:text-slate-500">-</span>
                      )}
                    </td>
                    <td className="py-3 pr-4 font-mono text-slate-600 dark:text-slate-300">{jobNs}</td>
                    <td className="py-3 pr-4 text-slate-500 dark:text-slate-400 tabular-nums">{fmtUnixNanoTime(j.submit_time, locale)}</td>
                    <td className="py-3 text-right">
                      <div className="flex flex-wrap items-center justify-end gap-1.5">
                        <Button
                          size="sm"
                          variant="primary"
                          onClick={() => setInspectingJob({ ...j, namespace: jobNs })}
                        >
                          <Activity className="h-3.5 w-3.5" />
                          <span>{tr('运行态', 'Runtime')}</span>
                        </Button>
                        {isAdmin && (
                          <Button size="sm" onClick={() => void loadJobForEdit({ id: j.id, namespace: jobNs })}>
                            <Pencil className="h-3.5 w-3.5" />
                            <span>{tr('编排编辑', 'Edit')}</span>
                          </Button>
                        )}
                        {isAdmin && (
                          <>
                            <button
                              type="button"
                              title={tr('启动 Job', 'Start Job')}
                              aria-label={tr(`启动 ${j.id}`, `Start ${j.id}`)}
                              disabled={!j.stop}
                              onClick={() =>
                                void jobLifecycle(clusterId, jobNs, j.id, 'start')
                                  .then(() => {
                                    toast.success(tr(`已启动 Job ${j.id}`, `Started Job ${j.id}`));
                                    return loadJobs();
                                  })
                                  .catch((ex) => setErr(ex.message))
                              }
                              className="rounded-lg p-1.5 text-slate-400 transition hover:bg-emerald-50 hover:text-emerald-600 disabled:opacity-35 disabled:pointer-events-none dark:hover:bg-emerald-500/15 dark:hover:text-emerald-400"
                            >
                              <Play className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              title={jobStopped ? tr('Job 已停止', 'Job is already stopped') : tr('停止 Job', 'Stop Job')}
                              aria-label={tr(`停止 ${j.id}`, `Stop ${j.id}`)}
                              disabled={jobStopped}
                              onClick={async () => {
                                if (
                                  !(await askConfirm(tr(`确认停止运行中的 Job「${j.id}」（Namespace: ${jobNs}）吗？`, `Stop running Job "${j.id}" (Namespace: ${jobNs})?`), {
                                    title: tr('停止 Job', 'Stop Job'),
                                    confirmText: tr('确认停止', 'Stop'),
                                    danger: true,
                                  }))
                                ) {
                                  return;
                                }
                                void jobLifecycle(clusterId, jobNs, j.id, 'stop')
                                  .then(() => {
                                    toast.success(tr(`已停止 Job ${j.id}`, `Stopped Job ${j.id}`));
                                    return loadJobs();
                                  })
                                  .catch((ex) => setErr(ex.message));
                              }}
                              className="rounded-lg p-1.5 text-slate-400 transition hover:bg-amber-50 hover:text-amber-600 disabled:opacity-35 disabled:pointer-events-none dark:hover:bg-amber-500/15 dark:hover:text-amber-400"
                            >
                              <CircleStop className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              title={tr('清理并彻底删除 Job', 'Purge and delete Job')}
                              aria-label={tr(`清理 ${j.id}`, `Purge ${j.id}`)}
                              onClick={async () => {
                                if (
                                  !(await askConfirm(tr(`确认清理并彻底删除 Job「${j.id}」（Namespace: ${jobNs}）吗？`, `Purge and permanently delete Job "${j.id}" (Namespace: ${jobNs})?`), {
                                    title: tr('清理删除 Job', 'Purge Job'),
                                    confirmText: tr('确认 Purge', 'Purge'),
                                    danger: true,
                                  }))
                                ) {
                                  return;
                                }
                                void jobLifecycle(clusterId, jobNs, j.id, 'purge')
                                  .then(() => {
                                    toast.success(tr(`已清理 Job ${j.id}`, `Purged Job ${j.id}`));
                                    return loadJobs();
                                  })
                                  .catch((ex) => setErr(ex.message));
                              }}
                              className="rounded-lg p-1.5 text-slate-400 transition hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15 dark:hover:text-rose-400"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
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
      )}
    </Card>
  );
}
