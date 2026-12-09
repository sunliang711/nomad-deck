import { useMemo } from 'react';
import type { Node } from '../../api/nodes.ts';
import { useI18n } from '../../lib/i18n';

/** Summary cards above the host matrix and cluster policy tabs. */
export function DockerStats({ nodes, nomadClusterCount, defaultDockerVersion }: { nodes: Node[]; nomadClusterCount: number; defaultDockerVersion?: string }) {
  const { tr } = useI18n();
  const stats = useMemo(() => {
    const total = nodes.length;
    const online = nodes.filter((n) => n.status === 'online').length;
    const managed = nodes.filter((n) => n.docker_mode === 'managed').length;
    const external = nodes.filter((n) => n.docker_mode === 'external').length;
    const absent = nodes.filter((n) => !n.docker_mode || n.docker_mode === 'absent').length;
    const running = nodes.filter((n) => n.docker_status === 'running' || n.docker_status === 'active').length;
    const verCounts = new Map<string, number>();
    for (const n of nodes) {
      if (n.docker_version) {
        verCounts.set(n.docker_version, (verCounts.get(n.docker_version) || 0) + 1);
      }
    }
    const topVersions = Array.from(verCounts.entries()).sort((a, b) => b[1] - a[1]);
    return { total, online, managed, external, absent, running, verCount: verCounts.size, topVersion: topVersions[0]?.[0] || '-' };
  }, [nodes]);

  return (
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
      <div className="rounded-xl border border-[#e3e8f1] bg-white px-4 py-3 dark:border-slate-800/90 dark:bg-[#0f172a]/95">
        <div className="text-[11px] text-slate-500 dark:text-slate-400">{tr('Docker 就绪节点', 'Docker Ready Hosts')}</div>
        <div className="mt-1 flex items-baseline gap-1.5">
          <span className="text-lg font-semibold tabular-nums text-slate-900 dark:text-slate-100">{stats.running}</span>
          <span className="text-xs text-slate-400">{tr(`/ ${stats.total} 台主机`, `/ ${stats.total} hosts`)}</span>
        </div>
        <div className="mt-1 text-[11px] text-slate-500">
          {tr(`在线主机 ${stats.online} 台`, `${stats.online} hosts online`)}
        </div>
      </div>
      <div className="rounded-xl border border-[#e3e8f1] bg-white px-4 py-3 dark:border-slate-800/90 dark:bg-[#0f172a]/95">
        <div className="text-[11px] text-slate-500 dark:text-slate-400">{tr('托管分布', 'Management Mode')}</div>
        <div className="mt-1 flex flex-wrap items-baseline gap-2 text-xs">
          <span className="text-lg font-semibold tabular-nums text-indigo-600 dark:text-indigo-400">{stats.managed}</span>
          <span className="text-slate-500">{tr('托管', 'Managed')}</span>
          <span className="text-slate-300 dark:text-slate-700">·</span>
          <span className="font-medium tabular-nums text-slate-700 dark:text-slate-300">{stats.external}</span>
          <span className="text-slate-500">{tr('外部', 'External')}</span>
          <span className="text-slate-300 dark:text-slate-700">·</span>
          <span className="font-medium tabular-nums text-slate-700 dark:text-slate-300">{stats.absent}</span>
          <span className="text-slate-500">{tr('未装', 'Absent')}</span>
        </div>
      </div>
      <div className="rounded-xl border border-[#e3e8f1] bg-white px-4 py-3 dark:border-slate-800/90 dark:bg-[#0f172a]/95">
        <div className="text-[11px] text-slate-500 dark:text-slate-400">{tr('版本一致性', 'Version Spread')}</div>
        <div className="mt-1 flex items-baseline gap-2">
          <span className="text-lg font-semibold tabular-nums text-slate-900 dark:text-slate-100">{stats.verCount}</span>
          <span className="text-xs text-slate-400">{tr('个版本', 'version(s)')}</span>
        </div>
        <div className="mt-1 truncate font-mono text-[11px] text-slate-500">
          {tr('主版本：', 'Primary: ')}{stats.topVersion}
        </div>
      </div>
      <div className="rounded-xl border border-[#e3e8f1] bg-white px-4 py-3 dark:border-slate-800/90 dark:bg-[#0f172a]/95">
        <div className="text-[11px] text-slate-500 dark:text-slate-400">{tr('Nomad 集群策略', 'Nomad Clusters')}</div>
        <div className="mt-1 flex items-baseline gap-1.5">
          <span className="text-lg font-semibold tabular-nums text-slate-900 dark:text-slate-100">{nomadClusterCount}</span>
          <span className="text-xs text-slate-400">{tr('个集群', 'cluster(s)')}</span>
        </div>
        <div className="mt-1 truncate font-mono text-[11px] text-slate-500">
          {tr('默认版本：', 'Default: ')}{defaultDockerVersion || tr('仓库最新版', 'Latest')}
        </div>
      </div>
    </div>
  );
}
