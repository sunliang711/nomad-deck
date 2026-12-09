import { Link } from 'react-router-dom';
import { Badge, Button, Card, Input, Switch } from '../../components/UI';
import { useI18n } from '../../lib/i18n';
import { DockerDaemonConfigFields } from './DockerConfigFields';
import type { ClusterDockerState } from './useClusterDocker';

/** Cluster Docker template and the template sync status of its clients. */
export function ClusterDefaultsCard({ cluster, isAdmin }: { cluster: ClusterDockerState; isAdmin: boolean }) {
  const { tr } = useI18n();
  const { selectedCluster, clusterDefaultVer, setClusterDefaultVer, clusterAutoInstall, setClusterAutoInstall, clusterCfg, setClusterCfg, defaultsBusy, clusterDockerHosts, loadClusterDockerHosts, pendingDockerHosts, absentDockerHosts, syncBusy, syncDrain, setSyncDrain, handleApplyClusterDocker, handleInstallMissingDocker, handleSaveClusterDefaults } = cluster;
  return (
    <Card
      title={tr('集群默认 Docker 配置模板', 'Cluster Docker Default Template')}
      description={tr('作为该集群所有节点的基础默认配置；单台主机未显式覆盖的字段将继承此处配置。', 'Base configuration inherited by all hosts in this cluster unless overridden per host.')}
      actions={
        isAdmin && selectedCluster ? (
          <Link
            to={`/nomad?id=${encodeURIComponent(selectedCluster.id)}&tab=ops&sub=proxy`}
            className="text-xs text-indigo-600 hover:underline dark:text-indigo-400"
          >
            {tr('配置集群代理 →', 'Cluster Proxy →')}
          </Link>
        ) : undefined
      }
    >
      <div className="space-y-4 text-xs">
        <div className="grid gap-3 sm:grid-cols-2 items-end">
          <Input
            label={tr('集群默认 Docker 版本（可选）', 'Cluster Default Docker Version (optional)')}
            placeholder={tr('默认：最新版', 'Default: latest')}
            disabled={!isAdmin || defaultsBusy}
            value={clusterDefaultVer}
            onChange={(e) => setClusterDefaultVer(e.target.value)}
          />
          <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 px-3 py-2 dark:border-slate-700">
            <div>
              <div className="font-medium text-slate-800 dark:text-slate-100">
                {tr('缺失时自动安装 Docker', 'Auto-install when missing')}
              </div>
              <div className="text-[11px] text-slate-500">
                {tr('部署或扩容 Nomad 时为缺少 Docker 的 Client 自动安装；版本留空则装最新版', 'Installs Docker on clients that lack it during Nomad deploys and joins; blank version installs the newest')}
              </div>
            </div>
            <Switch
              checked={clusterAutoInstall}
              disabled={!isAdmin || defaultsBusy}
              label={tr('缺失时自动安装 Docker', 'Auto-install when missing')}
              onChange={setClusterAutoInstall}
            />
          </div>
        </div>

        <DockerDaemonConfigFields
          value={clusterCfg}
          onChange={setClusterCfg}
          disabled={!isAdmin || defaultsBusy}
          dataRootEditable
          showPullProxy={false}
        />

        {isAdmin && (
          <div className="flex justify-end pt-1">
            <Button variant="primary" loading={defaultsBusy} onClick={() => void handleSaveClusterDefaults()}>
              {tr('保存集群默认模板', 'Save Cluster Defaults')}
            </Button>
          </div>
        )}

        <div className="space-y-2.5 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-medium text-slate-800 dark:text-slate-100">{tr('节点同步状态', 'Host Sync Status')}</div>
            <Button size="sm" variant="ghost" onClick={() => void loadClusterDockerHosts()}>
              {tr('刷新', 'Refresh')}
            </Button>
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            {tr('保存模板只更新配置，不会自动改动主机。下面列出与模板不一致或缺少 Docker 的主机，可在此一次性处理。', 'Saving the template does not touch hosts. Hosts out of sync or without Docker are listed below.')}
          </p>
          {clusterDockerHosts.length === 0 ? (
            <div className="text-slate-500">{tr('该集群暂无 Client 节点。', 'No Client nodes in this cluster.')}</div>
          ) : (
            <ul className="divide-y divide-slate-100 dark:divide-slate-800">
              {clusterDockerHosts.map((h) => (
                <li key={h.node_id} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
                  <span className="font-medium text-slate-800 dark:text-slate-100">
                    {h.node} <span className="font-mono text-slate-500">{h.version || ''}</span>
                  </span>
                  {h.mode === 'absent' ? (
                    <Badge tone="amber">{tr('未安装 Docker', 'Docker missing')}</Badge>
                  ) : h.config_state === 'synced' ? (
                    <Badge tone="green">{tr('与模板一致', 'In sync')}</Badge>
                  ) : h.config_state === 'pending' ? (
                    <Badge tone="amber">{tr('待下发', 'Pending')}</Badge>
                  ) : (
                    <Badge tone="neutral">{tr('未记录', 'Unknown')}</Badge>
                  )}
                </li>
              ))}
            </ul>
          )}
          {isAdmin && pendingDockerHosts.length > 0 && (
            <label className="flex items-center gap-2 pt-1 text-slate-700 dark:text-slate-200">
              <input type="checkbox" checked={syncDrain} onChange={(e) => setSyncDrain(e.target.checked)} />
              <span>{tr('下发前先疏散该节点上的工作负载（推荐，需要有其他可调度节点）', 'Drain workloads before restarting Docker (recommended; needs other schedulable nodes)')}</span>
            </label>
          )}
          {isAdmin && (pendingDockerHosts.length > 0 || absentDockerHosts.length > 0) && (
            <div className="flex flex-wrap gap-2 pt-1">
              {pendingDockerHosts.length > 0 && (
                <Button size="sm" variant="primary" loading={syncBusy} onClick={() => void handleApplyClusterDocker()}>
                  {tr(`下发到 ${pendingDockerHosts.length} 台待同步主机`, `Apply to ${pendingDockerHosts.length} host(s)`)}
                </Button>
              )}
              {absentDockerHosts.length > 0 && (
                <Button size="sm" loading={syncBusy} onClick={() => void handleInstallMissingDocker()}>
                  {tr(`为 ${absentDockerHosts.length} 台缺少 Docker 的节点安装`, `Install Docker on ${absentDockerHosts.length} host(s)`)}
                </Button>
              )}
            </div>
          )}
        </div>
      </div>
    </Card>
  );
}
