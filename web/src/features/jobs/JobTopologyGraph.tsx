import { useMemo, useState } from 'react';
import { Activity, Filter, Link2, Network } from 'lucide-react';
import type { JobStub } from '../../api/jobs.ts';
import { Badge, Button, EmptyState } from '../../components/ui';
import { useI18n } from '../../lib/i18n';
import {
  buildJobMap,
  buildJobTopologyLayout,
  collectConnectedChainKeys,
  formatJobDisplayName,
  peerHealth,
  type RelationPeerHealth,
} from '../../lib/jobRelations';

function healthDotClass(health: RelationPeerHealth): string {
  switch (health) {
    case 'running':
      return 'bg-emerald-500';
    case 'pending':
      return 'bg-amber-500';
    case 'stopped':
      return 'bg-slate-400';
    default:
      return 'bg-rose-500';
  }
}

export function JobTopologyGraph({
  jobs,
  allJobs,
  defaultNamespace,
  showNamespace,
  isAdmin,
  onInspectJob,
  onManageRelations,
  onFocusChain,
}: {
  jobs: JobStub[];
  allJobs: JobStub[];
  defaultNamespace: string;
  showNamespace: boolean;
  isAdmin: boolean;
  onInspectJob: (target: { id: string; namespace: string }) => void;
  onManageRelations: (job: JobStub) => void;
  onFocusChain: (key: string) => void;
}) {
  const { tr } = useI18n();
  const [selectedKey, setSelectedKey] = useState('');

  const allJobMap = useMemo(() => buildJobMap(allJobs, defaultNamespace), [allJobs, defaultNamespace]);
  const layout = useMemo(() => buildJobTopologyLayout(jobs, defaultNamespace), [jobs, defaultNamespace]);

  const highlightedKeys = useMemo(() => {
    if (!selectedKey) return null;
    if (!layout.nodes.some((n) => n.key === selectedKey)) return null;
    return collectConnectedChainKeys(selectedKey, jobs, defaultNamespace);
  }, [selectedKey, layout.nodes, jobs, defaultNamespace]);

  const selectedJob = selectedKey ? allJobMap.get(selectedKey) : undefined;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200/80 bg-slate-50/70 px-3 py-2 text-[11px] text-slate-600 dark:border-slate-800 dark:bg-slate-950/40 dark:text-slate-300">
        <div className="flex flex-wrap items-center gap-4">
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-0.5 w-5 bg-indigo-500" />
            <span>{tr('实线：模板 / Connect / Traefik 自动发现', 'Solid: Auto-discovered')}</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-0.5 w-5 border-t-2 border-dashed border-purple-500" />
            <span>{tr('虚线：手动补充关联', 'Dashed: Manual link')}</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-0.5 w-5 bg-rose-500" />
            <span>{tr('红线：目标未运行或异常', 'Red: Target not running')}</span>
          </span>
        </div>
        <span className="text-slate-400 dark:text-slate-500">
          {tr('左为调用方，右为被调用服务；点击节点高亮关联链路', 'Callers on left, services on right; click a node to highlight its chain')}
        </span>
      </div>

      {selectedKey && selectedJob && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-indigo-200 bg-indigo-50/70 px-3 py-2 text-xs dark:border-indigo-500/30 dark:bg-indigo-500/10">
          <div className="flex items-center gap-2">
            <span className={`h-2 w-2 rounded-full ${healthDotClass(layout.nodes.find((n) => n.key === selectedKey)?.health || 'missing')}`} />
            <span className="font-mono font-semibold text-indigo-950 dark:text-indigo-100">
              {formatJobDisplayName(selectedJob.namespace, selectedJob.id, showNamespace, defaultNamespace)}
            </span>
            <span className="text-indigo-700 dark:text-indigo-300">
              {tr(`调用 ${(selectedJob.calls || []).length} · 被调用 ${(selectedJob.called_by || []).length}`, `Calls ${(selectedJob.calls || []).length} · Callers ${(selectedJob.called_by || []).length}`)}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              size="sm"
              variant="primary"
              onClick={() => onInspectJob({ id: selectedJob.id, namespace: selectedJob.namespace || defaultNamespace })}
            >
              <Activity className="h-3.5 w-3.5" />
              <span>{tr('运行态', 'Runtime')}</span>
            </Button>
            <Button size="sm" onClick={() => onManageRelations(selectedJob)}>
              <Link2 className="h-3.5 w-3.5" />
              <span>{isAdmin ? tr('管理关联', 'Manage Links') : tr('查看详情', 'Details')}</span>
            </Button>
            <Button size="sm" onClick={() => onFocusChain(selectedKey)}>
              <Filter className="h-3.5 w-3.5" />
              <span>{tr('仅筛选此链路', 'Focus Chain')}</span>
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setSelectedKey('')}>
              {tr('取消高亮', 'Clear')}
            </Button>
          </div>
        </div>
      )}

      {layout.nodes.length === 0 ? (
        <EmptyState
          icon={<Network className="h-6 w-6" />}
          title={tr('当前筛选范围内暂无服务调用关系', 'No service dependencies in this view')}
          description={tr('当 Job 的模板使用 nomadService / service、开启 Connect upstreams、启用 Traefik 服务发现，或点击下方任务的「关联」按钮手动补充后，这里会自动绘出调用连线。', 'Add nomadService templates, Consul upstreams, Traefik Nomad discovery, or click a job below to add a manual link.')}
        />
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200/90 bg-slate-50/40 dark:border-slate-800 dark:bg-slate-950/30">
          <div className="relative" style={{ width: layout.width, height: layout.height, minWidth: '100%' }}>
            <svg
              width={layout.width}
              height={layout.height}
              className="pointer-events-none absolute inset-0"
              aria-hidden="true"
            >
              <defs>
                <marker id="job-rel-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="#6366f1" />
                </marker>
                <marker id="job-rel-arrow-manual" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="#a855f7" />
                </marker>
                <marker id="job-rel-arrow-alert" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="#e11d48" />
                </marker>
              </defs>
              {layout.edges.map((edge) => {
                const dimmed = highlightedKeys ? !(highlightedKeys.has(edge.sourceKey) && highlightedKeys.has(edge.targetKey)) : false;
                const stroke = edge.alert ? '#e11d48' : edge.manualOnly ? '#a855f7' : '#6366f1';
                const marker = edge.alert ? 'url(#job-rel-arrow-alert)' : edge.manualOnly ? 'url(#job-rel-arrow-manual)' : 'url(#job-rel-arrow)';
                const rawLabel = edge.labels.slice(0, 2).join(', ') + (edge.labels.length > 2 ? ` +${edge.labels.length - 2}` : '');
                const displayLabel = rawLabel.length > 20 ? `${rawLabel.slice(0, 19)}…` : rawLabel;
                const pillWidth = displayLabel
                  ? Math.min(188, Math.max(44, Math.ceil(Array.from(displayLabel).reduce((w, ch) => w + (ch.charCodeAt(0) > 127 ? 11 : 6.6), 0)) + 18))
                  : 0;
                const srcName = edge.sourceKey.split('\0').slice(1).join('\0');
                const tgtName = edge.targetKey.split('\0').slice(1).join('\0');
                const hoverParts = [`${srcName} → ${tgtName}`];
                if (edge.services.length > 0) hoverParts.push(`svc: ${edge.services.join(', ')}`);
                if (edge.notes.length > 0) hoverParts.push(edge.notes.join(' · '));
                return (
                  <g key={edge.id} opacity={dimmed ? 0.22 : 0.92}>
                    <path
                      d={edge.pathD}
                      fill="none"
                      stroke="transparent"
                      strokeWidth={12}
                      className="pointer-events-auto"
                    >
                      <title>{hoverParts.join(' · ')}</title>
                    </path>
                    <path
                      d={edge.pathD}
                      fill="none"
                      stroke={stroke}
                      strokeWidth={2}
                      strokeDasharray={edge.manualOnly ? '6 4' : undefined}
                      markerEnd={marker}
                    />
                    {displayLabel && (
                      <g transform={`translate(${edge.labelX}, ${edge.labelY})`}>
                        <rect
                          x={-pillWidth / 2}
                          y={-10}
                          width={pillWidth}
                          height={20}
                          rx={6}
                          className="fill-white stroke-slate-200 dark:fill-slate-900 dark:stroke-slate-700"
                        />
                        <text
                          textAnchor="middle"
                          dominantBaseline="central"
                          className="fill-slate-600 font-mono text-[10px] dark:fill-slate-300"
                        >
                          {displayLabel}
                        </text>
                      </g>
                    )}
                  </g>
                );
              })}
            </svg>

            {layout.nodes.map((node) => {
              const dimmed = highlightedKeys ? !highlightedKeys.has(node.key) : false;
              const isSelected = selectedKey === node.key;
              const jobObj = allJobMap.get(node.key);
              return (
                <div
                  key={node.key}
                  style={{ left: node.x, top: node.y, width: node.width, height: node.height }}
                  className={`absolute flex flex-col justify-between rounded-xl border p-2.5 text-xs transition ${
                    isSelected
                      ? 'border-indigo-500 bg-indigo-50/90 shadow-md ring-2 ring-indigo-500/20 dark:border-indigo-400 dark:bg-indigo-950/60'
                      : node.external
                        ? 'border-dashed border-rose-300 bg-rose-50/60 dark:border-rose-500/40 dark:bg-rose-950/20'
                        : 'border-slate-200 bg-white shadow-sm hover:border-indigo-300 dark:border-slate-700 dark:bg-slate-900 dark:hover:border-indigo-500/50'
                  } ${dimmed ? 'opacity-30' : 'opacity-100'}`}
                >
                  <button
                    type="button"
                    disabled={!jobObj}
                    onClick={() => setSelectedKey((prev) => (prev === node.key ? '' : node.key))}
                    className="flex items-center justify-between gap-1.5 text-left disabled:cursor-default"
                  >
                    <span className="flex items-center gap-1.5 min-w-0">
                      <span className={`h-2 w-2 shrink-0 rounded-full ${healthDotClass(node.health)}`} />
                      <span className="truncate font-mono font-semibold text-slate-900 dark:text-slate-100" title={node.id}>
                        {node.id}
                      </span>
                    </span>
                    {(showNamespace || node.external) && (
                      <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                        {node.namespace}
                      </span>
                    )}
                  </button>

                  <div className="flex items-center justify-between gap-1.5 text-[10px] text-slate-500 dark:text-slate-400">
                    <span className="truncate font-mono">
                      {node.external
                        ? tr('跨筛选/未列出', 'Outside filter')
                        : node.services.length > 0
                          ? `svc: ${node.services.join(', ')}`
                          : tr('调用方任务', 'Consumer')}
                    </span>
                    {jobObj && (
                      <button
                        type="button"
                        onClick={() => onManageRelations(jobObj)}
                        className="shrink-0 font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                      >
                        {tr('关联', 'Links')}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {layout.isolatedKeys.length > 0 && (
        <div className="space-y-2">
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
            {tr(`独立任务（暂无调用连线 · ${layout.isolatedKeys.length}）`, `Standalone Jobs (${layout.isolatedKeys.length})`)}
          </div>
          <div className="flex flex-wrap gap-2">
            {layout.isolatedKeys.map((k) => {
              const job = allJobMap.get(k);
              if (!job) return null;
              const ns = job.namespace || defaultNamespace;
              return (
                <div
                  key={k}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-slate-800 dark:bg-slate-900"
                >
                  <span className={`h-2 w-2 rounded-full ${healthDotClass(peerHealth(job))}`} />
                  <button
                    type="button"
                    onClick={() => onInspectJob({ id: job.id, namespace: ns })}
                    className="font-mono font-medium text-slate-800 hover:text-indigo-600 hover:underline dark:text-slate-200 dark:hover:text-indigo-400"
                  >
                    {formatJobDisplayName(ns, job.id, showNamespace, defaultNamespace)}
                  </button>
                  {(job.services || []).length > 0 && (
                    <Badge tone="neutral">{job.services![0]}</Badge>
                  )}
                  <button
                    type="button"
                    title={tr('管理服务调用关系', 'Manage service relations')}
                    onClick={() => onManageRelations(job)}
                    className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-indigo-600 dark:hover:bg-slate-800 dark:hover:text-indigo-400"
                  >
                    <Link2 className="h-3 w-3" />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
