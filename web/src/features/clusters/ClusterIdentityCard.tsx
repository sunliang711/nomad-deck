import { CheckCircle2, Circle, Pencil, Server, ShieldCheck } from 'lucide-react';
import { Badge, StatusBadge } from '../../components/ui';
import type { ClusterOpsState } from './useClusterOps';

/** Cluster identity, health and setup progress. */
export function ClusterIdentityCard({ o }: { o: ClusterOpsState }) {
  const { cluster, status, clusterNodes, isAdmin, quickActions, onRenamed, openRename, clusterVersion, isVault, initialized, healthy, isVaultAwaitInit, blocked, productName, isSingleMode, headerStatusValue, progressSteps, tr } = o;
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <div className="rounded-xl bg-indigo-50 p-3 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-300">
            {isVault ? <ShieldCheck className="h-5 w-5" /> : <Server className="h-5 w-5" />}
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100 break-all">{cluster.name}</h2>
              {isAdmin && onRenamed && (
                <button
                  type="button"
                  disabled={blocked}
                  onClick={openRename}
                  title={tr('重命名集群', 'Rename Cluster')}
                  aria-label={tr('重命名集群', 'Rename Cluster')}
                  className="inline-flex items-center rounded-md p-1 text-slate-400 transition hover:bg-slate-100 hover:text-indigo-600 disabled:pointer-events-none disabled:opacity-40 dark:hover:bg-slate-800 dark:hover:text-indigo-300"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
              )}
              <StatusBadge
                value={headerStatusValue}
                label={isVaultAwaitInit ? tr('已安装 · 待初始化', 'Installed · Pending Init') : undefined}
              />
              {(status?.maintenance_mode ?? cluster.maintenance_mode) && <Badge tone="amber">{tr('维护中', 'Maintenance')}</Badge>}
              <Badge>{clusterVersion === '-' ? tr('尚未安装', 'Not Installed') : `v${clusterVersion}`}</Badge>
            </div>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {productName} · {isSingleMode ? tr('单机体验', 'Single Node') : tr('高可用集群', 'HA Cluster')} · {status || clusterNodes.length > 0 ? tr(`${clusterNodes.length} 台主机`, `${clusterNodes.length} host(s)`) : tr('正在读取主机…', 'Loading hosts...')}
            </p>
          </div>
        </div>
        {initialized && quickActions && (
          <div className="flex flex-wrap items-center gap-2 shrink-0">{quickActions}</div>
        )}
      </div>

      {!(initialized && healthy) && (
        <ol className="mt-5 grid grid-cols-1 gap-2 border-t border-slate-100 pt-4 sm:grid-cols-3 dark:border-slate-800" aria-label={tr('集群搭建进度', 'Cluster setup progress')}>
          {progressSteps.map((step, i) => (
            <li
              key={step.label}
              className={`flex items-center gap-2 text-xs font-medium ${
                step.done ? 'text-emerald-700 dark:text-emerald-300' : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              {step.done ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <Circle className="h-4 w-4 shrink-0" />}
              <span>
                {i + 1}. {step.label}
              </span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
