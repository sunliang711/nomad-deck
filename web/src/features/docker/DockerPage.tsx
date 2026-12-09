import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowRight, RefreshCw } from 'lucide-react';
import { listClusters, type Cluster } from '../../api/clusters.ts';
import { listNodes, type Node } from '../../api/nodes.ts';
import { getSettings, syncDockerProxy } from '../../api/settings.ts';
import { buildDockerVolumeExportDownloadPath, buildDockerVolumeExportTicketPath, buildDockerVolumeImportPath } from '../../api/volumes.ts';
import { useConfirm } from '../../components/ConfirmDialog';
import { useToast } from '../../components/Toast';
import { Button, Card, ErrorAlert, LoadingState, PageHeader, PasswordConfirmModal, SectionTabs } from '../../components/UI';
import { VolumeExportModal } from '../../components/VolumeExportModal';
import { VolumeImportModal } from '../../components/VolumeImportModal';
import { useAuth } from '../../lib/auth';
import { useI18n } from '../../lib/i18n';
import { useOpsDrawer } from '../../lib/opsDrawer';
import { buildTabSearchParams, resolveTabParam } from '../../lib/selectionMemory';
import { ClusterDockerTab } from './ClusterDockerTab';
import { DockerBatchProgress } from './DockerBatchProgress';
import { DockerManagePanel } from './DockerManagePanel';
import { DockerStats } from './DockerStats';
import { HostDetailHeader, HostOverview } from './HostDetailHeader';
import { HostInspectTab } from './HostInspectTab';
import { HostMatrix } from './HostMatrix';
import { dockerHostPath, legacyDockerHostPath } from './navigation';
import type { DockerTab } from './types';
import { useClusterDocker } from './useClusterDocker';
import { useHostInspect } from './useHostInspect';
import { useInstallBatch } from './useInstallBatch';

export function DockerPage() {
  const { nodeId = '' } = useParams();
  const [searchParams] = useSearchParams();
  const legacyPath = !nodeId ? legacyDockerHostPath(searchParams) : null;
  if (legacyPath) return <Navigate to={legacyPath} replace />;

  // 主机变化时隔离表单、巡检结果与清理选择，避免跨主机复用状态。
  return <DockerRuntimePage key={nodeId} nodeId={nodeId} />;
}

function DockerRuntimePage({ nodeId }: { nodeId: string }) {
  const { isAdmin, user } = useAuth();
  const { tr } = useI18n();
  const { openTask } = useOpsDrawer();
  const askConfirm = useConfirm();
  const toast = useToast();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const tab: DockerTab = nodeId
    ? resolveTabParam(searchParams, isAdmin ? (['overview', 'inspect', 'config', 'proxy'] as const) : (['overview', 'inspect'] as const), 'overview')
    : resolveTabParam(searchParams, ['hosts', 'clusters'] as const, 'hosts');
  const [nodes, setNodes] = useState<Node[]>([]);
  const [clusters, setClusters] = useState<Cluster[]>([]);
  const [settings, setSettings] = useState<Record<string, any>>({});
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [syncProxyBusy, setSyncProxyBusy] = useState(false);

  // The cluster and batch hooks refresh the page data; load is defined after
  // them because it also updates the cluster selection, so they call it
  // through a stable wrapper.
  const loadRef = useRef<() => Promise<void>>(async () => {});
  const reload = useCallback(() => loadRef.current(), []);

  const batch = useInstallBatch({ userId: user?.id, nodes, setErr, reload });
  const cluster = useClusterDocker({
    clusters,
    settings,
    queryCluster: searchParams.get('cluster') || '',
    setErr,
    reload,
    saveInstallBatch: batch.saveInstallBatch,
  });
  const { syncLoaded } = cluster;

  const selectedHost = nodes.find((n) => n.id === nodeId) || null;
  const inspect = useHostInspect({ nodeId, tab, selectedHost });

  const switchTab = (next: DockerTab, extra?: Record<string, string>) => {
    if (next === 'hosts' || next === 'clusters') {
      const params = buildTabSearchParams(searchParams, next, 'hosts', { deleteKeys: ['node'], extra });
      navigate({ pathname: '/docker', search: params.toString() });
    } else {
      const targetNodeId = extra?.node || nodeId;
      if (targetNodeId) navigate(dockerHostPath(targetNodeId, next, searchParams));
    }
  };

  const load = useCallback(async () => {
    setErr('');
    try {
      const [nRes, cRes, sRes] = await Promise.all([listNodes(), listClusters(), getSettings()]);
      const nextNodes = nRes.nodes || [];
      const nextClusters = (cRes.clusters || []).filter((c) => c.type === 'nomad');
      const nextSettings = sRes.settings || {};
      setNodes(nextNodes);
      setClusters(cRes.clusters || []);
      setSettings(nextSettings);
      syncLoaded(nextClusters, nextSettings);
    } catch (ex: any) {
      setErr(ex?.message || tr('加载容器运行时状态失败', 'Failed to load container runtime state'));
    } finally {
      setLoading(false);
    }
  }, [tr, syncLoaded]);
  loadRef.current = load;

  useEffect(() => {
    void load();
  }, [load]);

  const { loadClusterDockerHosts } = cluster;
  const refreshCompletedBatch = useCallback(() => {
    void load();
    void loadClusterDockerHosts();
  }, [load, loadClusterDockerHosts]);

  const handleSyncPullProxy = async () => {
    if (syncProxyBusy) return;
    const confirmed = await askConfirm(
      tr(
        '将向所有沿用系统代理的 Docker 宿主机重新下发拉取代理配置并重启 Docker 守护进程（托管容器保持 live-restore）。确认继续？',
        'Reapply the system pull proxy configuration to all Docker hosts inheriting system proxy and restart Docker daemons (live-restore keeps managed containers running). Continue?',
      ),
      {
        title: tr('同步全局拉取代理', 'Sync Global Pull Proxy'),
        confirmText: tr('立即同步', 'Sync Now'),
      },
    );
    if (!confirmed) return;
    setSyncProxyBusy(true);
    try {
      const res = await syncDockerProxy();
      const count = Number(res?.count || 0);
      if (count > 0) {
        toast.success(tr(`已向 ${count} 台 Docker 主机下发代理同步任务`, `Submitted proxy sync tasks to ${count} Docker host(s)`));
        if (Array.isArray(res?.task_ids) && res.task_ids[0]) {
          openTask(res.task_ids[0], tr('同步 Docker 全局拉取代理', 'Sync Docker Pull Proxy'));
        }
      } else {
        toast.info(tr('没有需要同步的主机（所有主机已处于最新配置或使用自定义/直连策略）', 'No hosts needed proxy sync'));
      }
    } catch (ex: any) {
      toast.error(ex?.message || tr('同步拉取代理失败', 'Failed to sync pull proxy'));
    } finally {
      setSyncProxyBusy(false);
    }
  };

  const { installBatch, saveInstallBatch } = batch;
  const { nomadClusters } = cluster;
  const { pendingPrune, setPendingPrune, submitPrune, exportVolumeTarget, setExportVolumeTarget, importVolumeTarget, setImportVolumeTarget, setVolumeImportTask, inspectVolumes } = inspect;

  return (
    <div className="space-y-5">
      <PageHeader
        title={tr('容器运行时 (Docker)', 'Container Runtime (Docker)')}
        subtitle={nodeId ? tr('查看当前宿主机的 Docker 状态，管理配置、升级、巡检与资源清理。', 'View Docker status and manage configuration, upgrades, inspection and cleanup for this host.') : tr(
          '管理宿主机 Docker Engine、集群默认模板、滚动升级、磁盘空间与镜像缓存；容器工作负载编排与运行态请前往 Nomad Job 中心。',
          'Manage host Docker Engines, cluster default templates, rolling upgrades, disk usage, and image cache; manage container workloads in Nomad Job Center.',
        )}
        actions={
          <>
            <Link
              to="/jobs"
              className="inline-flex items-center gap-1.5 rounded-[10px] border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700/90 dark:bg-slate-800/90 dark:text-slate-200 dark:hover:bg-slate-700/90 transition"
            >
              <span>{tr('Nomad Job 中心', 'Nomad Job Center')}</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
            {isAdmin && !nodeId && (
              <Button loading={syncProxyBusy} disabled={nodes.length === 0} onClick={() => void handleSyncPullProxy()}>
                <RefreshCw className="h-4 w-4" />
                <span>{tr('同步全局拉取代理', 'Sync Pull Proxy')}</span>
              </Button>
            )}
            <Button onClick={() => void load()}>
              <RefreshCw className="h-4 w-4" />
              <span>{tr('刷新', 'Refresh')}</span>
            </Button>
          </>
        }
      />

      {installBatch && <DockerBatchProgress batch={installBatch} onChange={saveInstallBatch} onClose={() => saveInstallBatch(null)} onCompleted={refreshCompletedBatch} />}
      <ErrorAlert message={err} onClose={() => setErr('')} />

      {loading ? (
        <LoadingState label={tr('正在加载容器运行时数据...', 'Loading container runtime data...')} />
      ) : (
        <>
          {!nodeId && (
            <DockerStats nodes={nodes} nomadClusterCount={nomadClusters.length} defaultDockerVersion={settings['defaults.docker_version']} />
          )}

          <SectionTabs
            tabs={[
              { id: 'hosts', label: tr('宿主机矩阵', 'Host Engines'), badge: nodes.length },
              {
                id: 'clusters',
                label: tr('集群策略与滚动升级', 'Cluster Policy & Upgrade'),
                badge: nomadClusters.length,
                tip: tr('配置 Nomad 集群级 Docker 默认模板，以及按序疏散升级集群内托管节点。', 'Configure Nomad cluster Docker default templates and run rolling upgrades across managed Clients.'),
              },
            ]}
            active={nodeId ? 'hosts' : tab}
            onChange={(id) => switchTab(id as DockerTab)}
          />

          {nodeId && <HostDetailHeader nodeId={nodeId} host={selectedHost} tab={tab} isAdmin={isAdmin} err={err} switchTab={switchTab} />}

          {nodeId && selectedHost && tab === 'overview' && <HostOverview host={selectedHost} />}

          {tab === 'hosts' && <HostMatrix nodes={nodes} isAdmin={isAdmin} batch={batch} switchTab={switchTab} />}

          {nodeId && selectedHost && tab === 'config' && isAdmin && (
            <Card
              title={tr('宿主机 Docker 安装、配置与升级', 'Host Docker Install, Config & Upgrade')}
              description={tr('安装或升级当前宿主机的 Docker Engine、接管外部安装，或配置 daemon.json 镜像加速与自定义参数。', 'Install or upgrade Docker Engine on this host, adopt an existing engine, or configure daemon.json mirrors and custom options.')}
            >
              <DockerManagePanel
                key={`${selectedHost.id}:config`}
                node={{ id: selectedHost.id, name: selectedHost.name }}
                section="config"
                onTaskSubmitted={load}
              />
            </Card>
          )}

          {nodeId && selectedHost && tab === 'proxy' && isAdmin && (
            <Card
              title={tr('宿主机 Docker 镜像拉取代理', 'Host Docker Image Pull Proxy')}
              description={tr('单独配置或覆盖本机 Docker 拉取镜像使用的 HTTP(S) 代理；未设置时自动继承主机默认出站代理或 Nomad 集群代理。', 'Configure or override the HTTP(S) proxy used by Docker image pulls on this host; unset inherits the host default outbound proxy or Nomad cluster proxy.')}
            >
              <DockerManagePanel
                key={`${selectedHost.id}:proxy`}
                node={{ id: selectedHost.id, name: selectedHost.name }}
                section="proxy"
                onTaskSubmitted={load}
              />
            </Card>
          )}

          {nodeId && selectedHost && tab === 'inspect' && (
            <HostInspectTab host={selectedHost} nodeId={nodeId} isAdmin={isAdmin} inspect={inspect} onInstall={() => switchTab('config')} />
          )}

          {tab === 'clusters' && <ClusterDockerTab cluster={cluster} isAdmin={isAdmin} switchTab={switchTab} />}
        </>
      )}
      <PasswordConfirmModal
        open={!!pendingPrune && pendingPrune.nodeId === nodeId}
        title={tr('确认删除 Docker 数据卷', 'Confirm Docker Volume Deletion')}
        description={pendingPrune?.description}
        onClose={() => setPendingPrune(null)}
        onConfirm={async (password) => { if (pendingPrune) await submitPrune(pendingPrune, password); }}
      />
      {selectedHost && exportVolumeTarget && (
        <VolumeExportModal
          open={Boolean(exportVolumeTarget)}
          title={tr(`导出 Local Volume：${exportVolumeTarget.name}`, `Export Local Volume: ${exportVolumeTarget.name}`)}
          targetLabel={selectedHost.name}
          volumeName={exportVolumeTarget.name}
          volumePath={exportVolumeTarget.mountpoint}
          sizeLabel={exportVolumeTarget.size}
          inUseItems={exportVolumeTarget.runningContainers}
          ticketEndpoint={buildDockerVolumeExportTicketPath(selectedHost.id, exportVolumeTarget.name)}
          downloadEndpoint={buildDockerVolumeExportDownloadPath(selectedHost.id, exportVolumeTarget.name)}
          onClose={() => setExportVolumeTarget(null)}
        />
      )}
      {selectedHost && importVolumeTarget && (
        <VolumeImportModal
          open={Boolean(importVolumeTarget)}
          kind="docker_local"
          title={
            importVolumeTarget.allowEditName
              ? tr('导入为新的 Docker Local Volume', 'Import into New Docker Local Volume')
              : tr(`导入 Local Volume：${importVolumeTarget.name}`, `Import Local Volume: ${importVolumeTarget.name}`)
          }
          nodeId={selectedHost.id}
          targetLabel={selectedHost.name}
          initialVolumeName={importVolumeTarget.name}
          allowEditVolumeName={importVolumeTarget.allowEditName}
          existingVolumes={inspectVolumes.map((v) => ({ name: v.name, nonEmpty: (v.size_bytes || 0) > 0 }))}
          volumePath={importVolumeTarget.mountpoint}
          nonEmpty={importVolumeTarget.nonEmpty}
          inUseItems={importVolumeTarget.runningContainers}
          buildImportEndpoint={() => buildDockerVolumeImportPath(selectedHost.id)}
          onClose={() => setImportVolumeTarget(null)}
          onSubmitted={(taskId, volName) => {
            setVolumeImportTask({ id: taskId, nodeId: selectedHost.id });
            openTask(taskId, tr(`导入 Local Volume: ${volName}`, `Import Local Volume: ${volName}`));
          }}
        />
      )}
    </div>
  );
}
