import { Link } from 'react-router-dom';
import { Card, EmptyState, Select } from '../../components/UI';
import { useI18n } from '../../lib/i18n';
import { ClusterDefaultsCard } from './ClusterDefaultsCard';
import { ClusterUpgradeCard } from './ClusterUpgradeCard';
import type { DockerTab } from './types';
import type { ClusterDockerState } from './useClusterDocker';

/** Cluster policy tab: per Nomad cluster Docker template and rolling upgrade. */
export function ClusterDockerTab({
  cluster,
  isAdmin,
  switchTab,
}: {
  cluster: ClusterDockerState;
  isAdmin: boolean;
  switchTab: (next: DockerTab, extra?: Record<string, string>) => void;
}) {
  const { tr } = useI18n();
  const { nomadClusters, selectedCluster, setSelectedClusterId } = cluster;
  return (
    <div className="space-y-4">
      {nomadClusters.length === 0 ? (
        <Card>
          <EmptyState
            title={tr('尚未创建 Nomad 集群', 'No Nomad Clusters Created')}
            description={tr('创建 Nomad 集群后，可在此统一管理集群默认 Docker 配置模板和 Client 节点滚动升级。', 'Create a Nomad cluster to manage cluster-wide Docker defaults and rolling Client upgrades here.')}
            action={
              <Link
                to="/nomad"
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-700"
              >
                <span>{tr('前往 Nomad 集群', 'Go to Nomad Clusters')}</span>
              </Link>
            }
          />
        </Card>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#e3e8f1] bg-white px-5 py-3.5 dark:border-slate-800/90 dark:bg-[#0f172a]/95">
            <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              {tr('选择目标 Nomad 集群', 'Target Nomad Cluster')}
            </div>
            <div className="w-64">
              <Select
                size="sm"
                aria-label={tr('选择 Nomad 集群', 'Select Nomad Cluster')}
                value={selectedCluster?.id || ''}
                onChange={(e) => {
                  setSelectedClusterId(e.target.value);
                  switchTab('clusters', { cluster: e.target.value });
                }}
              >
                {nomadClusters.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.mode})
                  </option>
                ))}
              </Select>
            </div>
          </div>

          <div className="grid gap-5 xl:grid-cols-2">
            <ClusterUpgradeCard cluster={cluster} isAdmin={isAdmin} />
            <ClusterDefaultsCard cluster={cluster} isAdmin={isAdmin} />
          </div>
        </>
      )}
    </div>
  );
}
