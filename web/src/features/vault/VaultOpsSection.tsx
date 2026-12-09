import { Link } from 'react-router-dom';
import { Link2 } from 'lucide-react';
import { deployCluster, upgradeCluster, renewClusterCerts, rotateClusterCA, doctorCluster, reconcileCluster, getClusterGate, clusterNodeService, removeClusterNode } from '../../api/clusters.ts';
import { initVault } from '../../api/vault.ts';
import { ClusterOpsSection } from '../../components/ClusterOpsSection';
import type { VaultPageState } from './useVaultPage';

/** Status and operations tabs: the shared cluster status and operations section wired to Vault. */
export function VaultOpsSection({ v }: { v: VaultPageState }) {
  const { selectedId, status, setGateView, setErr, deployVer, setDeployVer, proxyEnabled, deployConfirmSwap, setDeployConfirmSwap, upVer, setUpVer, setShowJoin, setJoinNodeId, setJoinAdvertiseAddr, confirmSwap, setConfirmSwap, setPwAction, toast, tab, setTab, loadList, loadDetail, cluster, clusterNodes, handleOpenWebUI, handleUninstall, isAdmin, tr, openTask, openNodeLogs } = v;
  const opsProps = {
    product: 'vault' as const,
    cluster,
    status,
    clusterNodes,
    isAdmin,
    deployVer,
    setDeployVer,
    upVer,
    setUpVer,
    proxyEnabled,
    confirmSwap: deployConfirmSwap,
    setConfirmSwap: setDeployConfirmSwap,
    onDeploy: () =>
      deployCluster(selectedId, { version: deployVer.trim() || 'latest', confirm_swap: deployConfirmSwap })
        .then((r) => { if (r.task?.id) openTask(r.task.id, tr('部署 Vault', 'Deploy Vault')); })
        .catch((ex) => setErr(ex.message)),
    onInitVault: () =>
      initVault(selectedId, { key_shares: 5, key_threshold: 3 })
        .then((r) => { if (r.task?.id) openTask(r.task.id, tr('初始化 Vault 托管', 'Initialize Vault Custody')); })
        .catch((ex) => setErr(ex.message)),
    quickActions: (
      <Link to="/integrations" className="primary-button">
        <Link2 className="h-3.5 w-3.5" />
        <span>{tr('配置集群联动', 'Configure Integrations')}</span>
      </Link>
    ),
    onUpgrade: () =>
      upgradeCluster(selectedId, { version: upVer.trim() || 'latest', confirm: true })
        .then((r) => { if (r.task?.id) openTask(r.task.id, tr('滚动升级 Vault', 'Rolling Upgrade Vault')); })
        .catch((ex) => setErr(ex.message)),
    onRenewCerts: () =>
      renewClusterCerts(selectedId, {})
        .then((r) => { if (r.task?.id) openTask(r.task.id, tr('续期 Vault 证书', 'Renew Vault Certificates')); })
        .catch((ex) => setErr(ex.message)),
    onRotateCA: () => {
      setPwAction({
        title: tr('确认轮换 Vault 集群 CA', 'Rotate Vault Cluster CA'),
        run: async (pw) => {
          const r = await rotateClusterCA(selectedId, { current_password: pw });
          if (r.task?.id) openTask(r.task.id, tr('轮换 Vault CA', 'Rotate Vault CA'));
        },
      });
    },
    onDoctor: () =>
      doctorCluster(selectedId)
        .then((r) => toast.info(r.report?.summary || tr('Doctor 完成', 'Doctor finished')))
        .catch((ex) => setErr(ex.message)),
    onReconcile: () =>
      reconcileCluster(selectedId)
        .then((r) => { toast.success(r.report?.message || tr('已核对', 'Reconciled')); return loadDetail(); })
        .catch((ex) => setErr(ex.message)),
    onOpenWebUI: handleOpenWebUI,
    onUninstall: handleUninstall,
    onOpenJoin: () => { setJoinNodeId(''); setJoinAdvertiseAddr(''); setConfirmSwap(false); setShowJoin(true); },
    onOpenLogs: (n: any) => openNodeLogs(selectedId, n.node_id, tr(`Vault 日志: ${n.name}`, `Vault Logs: ${n.name}`)),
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
    onError: setErr,
    onRenamed: async () => {
      await Promise.all([loadList(), loadDetail()]);
    },
  };
  return (
    <div className="space-y-4">
      <ClusterOpsSection
        {...opsProps}
        section={tab === 'ops' ? 'ops' : 'status'}
        onOpenStatusTab={() => setTab('status')}
      />
    </div>
  );
}
