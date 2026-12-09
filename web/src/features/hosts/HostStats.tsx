import { Link } from 'react-router-dom';
import { ArrowUpRight } from 'lucide-react';
import { fmtBytes } from '../../lib/api';
import type { InfraPageState } from './useInfraPage';

/** Host list summary: online hosts, Docker readiness, CPU and memory totals. */
export function HostStats({ v }: { v: InfraPageState }) {
  const { tr, nodes } = v;
  return (
    <>
          {nodes.length > 0 && (() => {
            const onlineCount = nodes.filter((n) => n.status === 'online').length;
            const dockerReadyCount = nodes.filter((n) => n.docker_status === 'running' || n.docker_status === 'active').length;
            const totalCPU = nodes.reduce((sum, n) => sum + (Number(n.cpu_cores) || 0), 0);
            const totalMem = nodes.reduce((sum, n) => sum + (Number(n.mem_total_bytes) || 0), 0);
            return (
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="flex flex-col rounded-xl border border-[#e3e8f1] bg-white px-3 py-3 sm:px-4 dark:border-slate-800/90 dark:bg-[#0f172a]/95">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">{tr('主机在线状态', 'Hosts Online')}</div>
                  <div className="mt-auto flex flex-wrap items-baseline gap-x-1.5 pt-1">
                    <span className="text-lg font-semibold tabular-nums text-slate-900 dark:text-slate-100">{onlineCount}</span>
                    <span className="text-xs text-slate-400">{tr(`/ ${nodes.length} 台在线`, `/ ${nodes.length} online`)}</span>
                  </div>
                </div>
                <div className="flex flex-col rounded-xl border border-[#e3e8f1] bg-white px-3 py-3 sm:px-4 dark:border-slate-800/90 dark:bg-[#0f172a]/95">
                  <div className="flex items-start justify-between gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                    <span>{tr('Docker 运行环境', 'Docker Runtime')}</span>
                    <Link to="/docker" aria-label={tr('Docker 管理中心', 'Docker Console')} title={tr('Docker 管理中心', 'Docker Console')} className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap text-indigo-600 hover:underline dark:text-indigo-400">
                      <span className="hidden sm:inline">{tr('管理中心', 'Console')}</span>
                      <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </Link>
                  </div>
                  <div className="mt-auto flex flex-wrap items-baseline gap-x-1.5 pt-1">
                    <span className="text-lg font-semibold tabular-nums text-slate-900 dark:text-slate-100">{dockerReadyCount}</span>
                    <span className="text-xs text-slate-400">{tr(`/ ${nodes.length} 台就绪`, `/ ${nodes.length} ready`)}</span>
                  </div>
                </div>
                <div className="flex flex-col rounded-xl border border-[#e3e8f1] bg-white px-3 py-3 sm:px-4 dark:border-slate-800/90 dark:bg-[#0f172a]/95">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">{tr('CPU 核心汇总', 'Total CPU Cores')}</div>
                  <div className="mt-auto flex flex-wrap items-baseline gap-x-1.5 pt-1">
                    <span className="text-lg font-semibold tabular-nums text-slate-900 dark:text-slate-100">{totalCPU}</span>
                    <span className="text-xs text-slate-400">vCPU</span>
                  </div>
                </div>
                <div className="flex flex-col rounded-xl border border-[#e3e8f1] bg-white px-3 py-3 sm:px-4 dark:border-slate-800/90 dark:bg-[#0f172a]/95">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">{tr('内存容量汇总', 'Total Memory')}</div>
                  <div className="mt-auto flex items-baseline pt-1">
                    <span className="text-lg font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                      {totalMem > 0 ? fmtBytes(totalMem) : '-'}
                    </span>
                  </div>
                </div>
              </div>
            );
          })()}
    </>
  );
}
