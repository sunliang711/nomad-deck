import { Search } from 'lucide-react';
import type { JobCenterPageState } from './useJobCenterPage';

/** Status filter and search over the job list. */
export function JobListFilters({ v }: { v: JobCenterPageState }) {
  const { namespace, statusFilter, setStatusFilter, searchQuery, setSearchQuery, jobStats, tr } = v;
  return (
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

      <div className="relative w-full sm:w-64">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder={tr('搜索 Job 名称、类型、驱动或命名空间…', 'Search job name, type, driver, or namespace...')}
          className="w-full rounded-xl border border-slate-200 bg-white py-1.5 pl-9 pr-3 text-xs text-slate-800 placeholder:text-slate-400 focus:border-indigo-400 focus:outline-none dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100"
        />
      </div>
    </div>
  );
}
