import { Link } from 'react-router-dom';
import { FileCode2 } from 'lucide-react';
import { clusterNodeService, deployCluster, doctorCluster, getClusterGate, reconcileCluster, removeClusterNode, renewClusterCerts, rotateClusterCA, upgradeCluster } from '../../api/clusters.ts';
import { listNodePools, rotateNomadGossip } from '../../api/nomad.ts';
import { ClusterOpsSection } from '../clusters/ClusterOpsSection';
import { NomadClusterProxyPanel } from './NomadClusterProxyPanel';
import { NomadClusterSettingsPanel } from './NomadClusterSettingsPanel';
import type { NomadPageState } from './useNomadPage';

/** Status and operations tabs: the shared cluster status and operations section wired to Nomad. */
export function NomadOpsSection({ v }: { v: NomadPageState }) {
  const { selectedId, status, pools, setPools, setErr, memberRecords, setConfigMember, setConfigMemberTab, deployVer, setDeployVer, upVer, setUpVer, setShowJoin, setJoinNodeId, setJoinAdvertiseAddr, proxyEnabled, drainClients, setDrainClients, setGateView, setPwAction, toast, tab, setTab, opsSubTab, setOpsSubTab, loadList, loadOpsTab, cluster, handleRevealMgmtToken, handleOpenWebUI, handleUninstall, clusterNodes, nodeConfigs, isAdmin, tr, openTask, openNodeLogs, syncClusterName } = v;
  const opsProps = {
    product: 'nomad' as const,
    cluster,
    status,
    clusterNodes,
    isAdmin,
    deployVer,
    setDeployVer,
    upVer,
    setUpVer,
    proxyEnabled,
    drainClients,
    setDrainClients,
    onDeploy: () =>
      deployCluster(selectedId, { version: deployVer.trim() || 'latest' })
        .then((r) => { if (r.task?.id) openTask(r.task.id, tr('部署 Nomad', 'Deploy Nomad')); })
        .catch((ex) => setErr(ex.message)),
    onUpgrade: () =>
      upgradeCluster(selectedId, { version: upVer.trim() || 'latest', drain_clients: drainClients, confirm: true })
        .then((r) => { if (r.task?.id) openTask(r.task.id, tr('滚动升级 Nomad', 'Rolling Upgrade Nomad')); })
        .catch((ex) => setErr(ex.message)),
    onRenewCerts: () =>
      renewClusterCerts(selectedId, {})
        .then((r) => { if (r.task?.id) openTask(r.task.id, tr('续期 Nomad 证书', 'Renew Nomad Certificates')); })
        .catch((ex) => setErr(ex.message)),
    onRotateCA: () => {
      setPwAction({
        title: tr('确认轮换 Nomad 集群 CA', 'Rotate Nomad Cluster CA'),
        run: async (pw) => {
          const r = await rotateClusterCA(selectedId, { current_password: pw });
          if (r.task?.id) openTask(r.task.id, tr('轮换 Nomad CA', 'Rotate Nomad CA'));
        },
      });
    },
    onRotateGossip: () => {
      setPwAction({
        title: tr('确认轮换 Nomad Gossip 密钥', 'Rotate Nomad Gossip Key'),
        run: async (pw) => {
          const r = await rotateNomadGossip(selectedId, pw);
          if (r.task?.id) openTask(r.task.id, tr('轮换 Gossip 密钥', 'Rotate Gossip Key'));
        },
      });
    },
    onDoctor: () =>
      doctorCluster(selectedId)
        .then((r) => toast.info(r.report?.summary || tr('Doctor 完成', 'Doctor finished')))
        .catch((ex) => setErr(ex.message)),
    onReconcile: () =>
      reconcileCluster(selectedId)
        .then((r) => { toast.success(r.report?.message || tr('已核对', 'Reconciled')); return loadOpsTab(); })
        .catch((ex) => setErr(ex.message)),
    onRevealRootToken: handleRevealMgmtToken,
    onOpenWebUI: handleOpenWebUI,
    onUninstall: handleUninstall,
    onOpenJoin: () => { setJoinNodeId(''); setJoinAdvertiseAddr(''); setShowJoin(true); },
    onOpenLogs: (n: any) => openNodeLogs(selectedId, n.node_id, tr(`Nomad 日志: ${n.name}`, `Nomad Logs: ${n.name}`)),
    onCheckGate: (n: any) =>
      getClusterGate(selectedId, n.node_id)
        .then((r) => setGateView(r.gate))
        .catch((ex) => setErr(ex.message)),
    onRestartNode: (n: any) =>
      clusterNodeService(selectedId, n.node_id, 'restart', {})
        .then((r) => { if (r.task?.id) openTask(r.task.id, tr(`重启节点: ${n.name}`, `Restart Node: ${n.name}`)); })
        .catch((ex) => setErr(ex.message)),
    onRemoveNode: (n: any, force: boolean) =>
      removeClusterNode(selectedId, n.node_id, force)
        .then((r) => { if (r.task?.id) openTask(r.task.id, tr(`${force ? '强制移出' : '缩容'}节点: ${n.name}`, `${force ? 'Force Remove' : 'Remove'} Node: ${n.name}`)); })
        .catch((ex) => setErr(ex.message)),
    nodeConfigs,
    onConfigureNode: (n: any) => {
      const full = memberRecords.find((m) => m.node_id === n.node_id) || {
        ...n,
        install_state: n.installed_version ? 'installed' : 'pending',
        config: {},
      };
      setConfigMemberTab(undefined);
      setConfigMember(full);
      if (cluster?.init_state === 'initialized' && pools.length === 0) {
        void listNodePools(selectedId)
          .then((r) => setPools(r.node_pools || []))
          .catch(() => {});
      }
    },
    quickActions: (
      <Link to={`/jobs?cluster_id=${encodeURIComponent(selectedId)}`} className="primary-button">
        <FileCode2 className="h-3.5 w-3.5" />
        <span>{tr('前往 Job 中心', 'Go to Job Center')}</span>
      </Link>
    ),
    onError: setErr,
    onRenamed: async (newName: string) => {
      syncClusterName(selectedId, newName);
      await Promise.all([loadList(), loadOpsTab()]);
    },
  };
  const isNotDeployed =
    !clusterNodes.some(
      (n: any) =>
        Boolean(n.installed_version) ||
        (n.install_state && n.install_state !== 'pending') ||
        n.service_status === 'active',
    ) && cluster.init_state === 'uninitialized';
  return (
    <div className="space-y-4">
      <ClusterOpsSection
        {...opsProps}
        section={tab === 'ops' ? 'ops' : 'status'}
        opsSubTab={opsSubTab}
        onOpsSubTabChange={setOpsSubTab}
        onOpenStatusTab={() => setTab('status')}
        onOpenConfigTab={() => setOpsSubTab('config')}
        clusterSettingsPanel={
          <NomadClusterSettingsPanel
            cluster={cluster}
            members={memberRecords}
            isNotDeployed={isNotDeployed}
            onSaved={async (taskId) => {
              if (taskId) openTask(taskId, tr(`更新集群配置: ${cluster?.name || ''}`, `Update Cluster Config: ${cluster?.name || ''}`));
              else toast.success(tr('集群配置已保存', 'Cluster config saved'));
              await loadOpsTab();
            }}
          />
        }
        clusterProxyPanel={
          <NomadClusterProxyPanel
            cluster={cluster}
            members={memberRecords}
            isNotDeployed={isNotDeployed}
            onSaved={async (taskId) => {
              if (taskId) openTask(taskId, tr(`更新集群代理: ${cluster?.name || ''}`, `Update Cluster Proxy: ${cluster?.name || ''}`));
              else toast.success(tr('集群代理已保存', 'Cluster proxy saved'));
              await loadOpsTab();
            }}
          />
        }
      />
    </div>
  );
}
