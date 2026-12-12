import { useMemo, useState } from 'react';
import { Activity, ArrowDown, ArrowUp, ArrowUpDown, CircleStop, FilePlus2, Link2, Network, Pencil, Play, Sparkles, Table2, Trash2 } from 'lucide-react';
import { jobLifecycle, type JobRelation, type JobStub } from '../../api/jobs.ts';
import { fmtUnixNanoTime } from '../../lib/api';
import { buildJobMap, isManualOnlyRelation, jobRefKey, peerHealth } from '../../lib/jobRelations';
import { isJobStopped, jobSelectionKey, toggleAllVisibleJobs } from '../../lib/jobSelection';
import type { JobSortField, JobSortState } from '../../lib/jobSorting';
import { Badge, Button, Card, EmptyState, StatusBadge } from '../../components/ui';
import { JobTopologyGraph } from './JobTopologyGraph';
import { JobVaultRefsCell, JobVaultRefsModal } from './JobVaultRefsCell';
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

function JobRelationsCell({
  job,
  jobMap,
  defaultNamespace,
  showNamespace,
  isAdmin,
  onOpen,
  tr,
}: {
  job: JobStub;
  jobMap: Map<string, JobStub>;
  defaultNamespace: string;
  showNamespace: boolean;
  isAdmin: boolean;
  onOpen: () => void;
  tr: (zh: string, en: string) => string;
}) {
  const calls: JobRelation[] = Array.isArray(job.calls) ? job.calls : [];
  const calledBy: JobRelation[] = Array.isArray(job.called_by) ? job.called_by : [];
  const currentNs = job.namespace || defaultNamespace;
  if (calls.length === 0 && calledBy.length === 0) {
    return (
      <button
        type="button"
        onClick={onOpen}
        className="text-[11px] text-slate-400 hover:text-indigo-600 dark:text-slate-500 dark:hover:text-indigo-400"
        title={isAdmin ? tr('添加服务调用关系', 'Add service dependency') : tr('查看服务关系', 'View service relations')}
      >
        {isAdmin ? tr('+ 关联', '+ Link') : '-'}
      </button>
    );
  }

  const renderPill = (rel: JobRelation, direction: 'out' | 'in', idx: number) => {
    const peerNs = rel.namespace || defaultNamespace;
    const peer = jobMap.get(jobRefKey(peerNs, rel.job_id, defaultNamespace));
    const health = peerHealth(peer);
    const manualOnly = isManualOnlyRelation(rel);
    const label = showNamespace || peerNs !== currentNs ? `${peerNs}/${rel.job_id}` : rel.job_id;
    const alert = direction === 'out' && health !== 'running';
    const tip = `${direction === 'out' ? '→' : '←'} ${peerNs}/${rel.job_id}${rel.service ? ` (${rel.service})` : ''}${rel.note ? ` · ${rel.note}` : ''}`;
    return (
      <button
        key={`${direction}:${peerNs}:${rel.job_id}:${rel.service || ''}:${idx}`}
        type="button"
        onClick={onOpen}
        title={tip}
        className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[11px] font-medium transition ${
          manualOnly ? 'border-dashed ' : ''
        }${
          alert
            ? 'border-rose-300 bg-rose-50 text-rose-700 hover:border-rose-400 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-300'
            : direction === 'out'
              ? 'border-indigo-200 bg-indigo-50/80 text-indigo-700 hover:border-indigo-300 dark:border-indigo-500/30 dark:bg-indigo-500/15 dark:text-indigo-200'
              : 'border-emerald-200 bg-emerald-50/80 text-emerald-700 hover:border-emerald-300 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-200'
        }`}
      >
        <span>{direction === 'out' ? '→' : '←'}</span>
        <span>{label}</span>
        {rel.service && rel.service !== rel.job_id && (
          <span className="opacity-70">:{rel.service}</span>
        )}
      </button>
    );
  };

  return (
    <div className="flex flex-wrap items-center gap-1 max-w-[280px]">
      {calls.slice(0, 2).map((rel, i) => renderPill(rel, 'out', i))}
      {calls.length > 2 && (
        <button type="button" onClick={onOpen} className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
          +{calls.length - 2}
        </button>
      )}
      {calledBy.slice(0, 2).map((rel, i) => renderPill(rel, 'in', i))}
      {calledBy.length > 2 && (
        <button type="button" onClick={onOpen} className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
          +{calledBy.length - 2}
        </button>
      )}
    </div>
  );
}

/** Job list with selection, batch and per-job actions. */
export function JobListTable({ v }: { v: JobCenterPageState }) {
  const { clusterId, namespace, jobs, statusFilter, setStatusFilter, searchQuery, setSearchQuery, sortState, toggleSort, setSelectedJobKeys, batchPurging, setErr, toast, askConfirm, updatePageTab, setInspectingJob, effectiveBuilderNamespace, loadJobs, loadJobForEdit, jobStats, filteredJobs, selectedKeySet, selectedPartitions, allVisibleSelected, selectAllRef, handleBatchPurge, startFreshDraft, listViewMode, setListViewMode, relationFocusKey, setRelationFocusKey, setRelationsTarget, formatDependentImpactWarning, isAdmin, isEditingJob, locale, tr } = v;
  const [vaultInspectJob, setVaultInspectJob] = useState<JobStub | null>(null);
  const allJobMap = useMemo(() => buildJobMap(jobs, effectiveBuilderNamespace), [jobs, effectiveBuilderNamespace]);
  const showNs = namespace === '*';
  return (
    <Card
      title={tr(`运行态 Jobs (${filteredJobs.length})`, `Runtime Jobs (${filteredJobs.length})`)}
      description={tr('点击任意 Job 名称或「运行态」可直接查看副本状态、实时日志、资源监控、文件浏览器与 Web 终端', 'Click any job name or "Runtime" to inspect allocations, live logs, metrics, files, and Web Exec')}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          {isAdmin && listViewMode === 'table' && selectedPartitions.selected.length > 0 && (
            <>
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
            </>
          )}
          <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs dark:border-slate-700 dark:bg-slate-900">
            <button
              type="button"
              onClick={() => setListViewMode('table')}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition ${
                listViewMode === 'table'
                  ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-slate-100'
                  : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <Table2 className="h-3.5 w-3.5" />
              <span>{tr('表格', 'Table')}</span>
            </button>
            <button
              type="button"
              onClick={() => setListViewMode('topology')}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition ${
                listViewMode === 'topology'
                  ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-slate-100'
                  : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <Network className="h-3.5 w-3.5" />
              <span>{tr('关系图', 'Topology')}</span>
            </button>
          </div>
        </div>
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
            {relationFocusKey && (
              <Button size="sm" variant="ghost" onClick={() => setRelationFocusKey('')}>
                <span>{tr('退出链路聚焦', 'Clear Chain Filter')}</span>
              </Button>
            )}
            {searchQuery.trim() && (
              <Button size="sm" variant="ghost" onClick={() => setSearchQuery('')}>
                <span>{tr('清空搜索', 'Clear Search')}</span>
              </Button>
            )}
          </div>
        </div>
      ) : listViewMode === 'topology' ? (
        <JobTopologyGraph
          jobs={filteredJobs}
          allJobs={jobs}
          defaultNamespace={effectiveBuilderNamespace}
          showNamespace={showNs}
          isAdmin={isAdmin}
          onInspectJob={(target) => setInspectingJob(target)}
          onManageRelations={(targetJob) => setRelationsTarget(targetJob)}
          onFocusChain={(key) => setRelationFocusKey(key)}
        />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1020px] text-left text-xs whitespace-nowrap">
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
                <th className="py-2.5 pr-4 font-medium">{tr('调用关系', 'Relations')}</th>
                <th className="py-2.5 pr-4 font-medium">{tr('Vault 引用', 'Vault')}</th>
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
                    <td className="py-3 pr-4">
                      <JobRelationsCell
                        job={j}
                        jobMap={allJobMap}
                        defaultNamespace={effectiveBuilderNamespace}
                        showNamespace={showNs}
                        isAdmin={isAdmin}
                        onOpen={() => setRelationsTarget(j)}
                        tr={tr}
                      />
                    </td>
                    <td className="py-3 pr-4">
                      <JobVaultRefsCell
                        job={j}
                        isEn={locale === 'en'}
                        tr={tr}
                        onInspect={() => setVaultInspectJob(j)}
                      />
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
                        {(isAdmin || (j.calls?.length || 0) > 0 || (j.called_by?.length || 0) > 0 || (j.services?.length || 0) > 0) && (
                          <button
                            type="button"
                            title={isAdmin ? tr('管理服务调用关系', 'Manage service relations') : tr('查看服务调用关系', 'View service relations')}
                            aria-label={tr(`管理 ${j.id} 调用关系`, `Manage relations for ${j.id}`)}
                            onClick={() => setRelationsTarget(j)}
                            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-indigo-50 hover:text-indigo-600 dark:hover:bg-indigo-500/15 dark:hover:text-indigo-400"
                          >
                            <Link2 className="h-3.5 w-3.5" />
                          </button>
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
                                const impact = formatDependentImpactWarning([j]);
                                if (
                                  !(await askConfirm(tr(`确认停止运行中的 Job「${j.id}」（Namespace: ${jobNs}）吗？`, `Stop running Job "${j.id}" (Namespace: ${jobNs})?`) + impact, {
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
                                const impact = formatDependentImpactWarning([j]);
                                if (
                                  !(await askConfirm(tr(`确认清理并彻底删除 Job「${j.id}」（Namespace: ${jobNs}）吗？`, `Purge and permanently delete Job "${j.id}" (Namespace: ${jobNs})?`) + impact, {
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
      <JobVaultRefsModal
        job={vaultInspectJob}
        defaultNamespace={effectiveBuilderNamespace}
        onClose={() => setVaultInspectJob(null)}
        tr={tr}
      />
    </Card>
  );
}
