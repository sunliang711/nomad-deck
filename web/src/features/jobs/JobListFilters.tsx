import { ArrowDownWideNarrow, ArrowUpNarrowWide, Filter, Search, X } from 'lucide-react';
import { Select } from '../../components/ui';
import { defaultSortDirection, type JobSortField } from '../../lib/jobSorting';
import type { JobCenterPageState } from './useJobCenterPage';

/** Status filter, sort selector, and search over the job list. */
export function JobListFilters({ v }: { v: JobCenterPageState }) {
  const { statusFilter, setStatusFilter, searchQuery, setSearchQuery, sortState, setSortState, toggleSort, jobStats, relationFocusKey, setRelationFocusKey, namespace, tr } = v;
  const focusLabel = relationFocusKey
    ? (() => {
        const [ns, ...rest] = relationFocusKey.split('\0');
        const id = rest.join('\0');
        return namespace === '*' ? `${ns}/${id}` : id;
      })()
    : '';
  return (
    <div className="space-y-2">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-1.5">
        {[
          { id: 'all', label: tr('全部', 'All'), count: jobStats.total },
          { id: 'running', label: tr('运行中', 'Running'), count: jobStats.running },
          { id: 'pending', label: tr('等待中', 'Pending'), count: jobStats.pending },
          { id: 'stopped', label: tr('已停止', 'Stopped'), count: jobStats.stopped },
        ].map((f) => {
          const active = statusFilter === f.id;
          const pendingAttention = f.id === 'pending' && !active && f.count > 0;
          return (
            <button
              key={f.id}
              type="button"
              onClick={() => setStatusFilter(f.id as typeof statusFilter)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                active
                  ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:border-indigo-400 dark:bg-indigo-500/20 dark:text-indigo-200'
                  : pendingAttention
                  ? 'border-amber-200 bg-amber-50/70 text-amber-800 hover:border-amber-300 dark:border-amber-500/35 dark:bg-amber-500/10 dark:text-amber-200'
                  : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300'
              }`}
            >
              <span>{f.label}</span>
              <span className="font-mono text-[11px] opacity-75">{f.count}</span>
            </button>
          );
        })}
      </div>

      <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
        <div className="flex items-center gap-1.5">
          <div className="w-32">
            <Select
              aria-label={tr('排序字段', 'Sort field')}
              size="sm"
              value={sortState.field}
              onChange={(e) => {
                const field = e.target.value as JobSortField;
                setSortState({ field, direction: defaultSortDirection(field) });
              }}
            >
              <option value="updated">{tr('最近更新', 'Recently Updated')}</option>
              <option value="id">{tr('Job 名称', 'Job Name')}</option>
              <option value="status">{tr('运行状态', 'Status')}</option>
              <option value="type">{tr('类型', 'Type')}</option>
              <option value="driver">{tr('驱动', 'Driver')}</option>
              <option value="namespace">{tr('命名空间', 'Namespace')}</option>
            </Select>
          </div>
          <button
            type="button"
            onClick={() => toggleSort(sortState.field)}
            title={
              sortState.direction === 'desc'
                ? tr('当前降序，点击切换升序', 'Descending; click to sort ascending')
                : tr('当前升序，点击切换降序', 'Ascending; click to sort descending')
            }
            aria-label={
              sortState.direction === 'desc'
                ? tr('切换为升序', 'Switch to ascending')
                : tr('切换为降序', 'Switch to descending')
            }
            className="inline-flex h-[30px] w-[30px] items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition hover:border-slate-300 hover:text-slate-900 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 dark:hover:border-slate-700 dark:hover:text-slate-100"
          >
            {sortState.direction === 'desc' ? (
              <ArrowDownWideNarrow className="h-3.5 w-3.5" />
            ) : (
              <ArrowUpNarrowWide className="h-3.5 w-3.5" />
            )}
          </button>
        </div>

        <div className="relative flex-1 sm:w-64 sm:flex-initial">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={tr('搜索 Job 名称、服务、Vault 角色/路径、类型或驱动…', 'Search job name, service, Vault role/path, type, or driver...')}
            className="w-full rounded-xl border border-slate-200 bg-white py-1.5 pl-9 pr-3 text-xs text-slate-800 placeholder:text-slate-400 focus:border-indigo-400 focus:outline-none dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100"
          />
        </div>
      </div>
    </div>
    {focusLabel && (
      <div className="flex items-center justify-between gap-2 rounded-xl border border-indigo-200 bg-indigo-50/70 px-3 py-1.5 text-xs text-indigo-800 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-200">
        <span className="inline-flex items-center gap-1.5">
          <Filter className="h-3.5 w-3.5" />
          <span>{tr(`正在仅查看「${focusLabel}」的服务调用上下游链路`, `Showing connected service chain for "${focusLabel}"`)}</span>
        </span>
        <button
          type="button"
          onClick={() => setRelationFocusKey('')}
          className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-medium hover:bg-indigo-100 dark:hover:bg-indigo-500/20"
        >
          <X className="h-3.5 w-3.5" />
          <span>{tr('退出聚焦', 'Clear')}</span>
        </button>
      </div>
    )}
    </div>
  );
}
