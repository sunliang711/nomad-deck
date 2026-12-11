import {
  deployCluster,
  upgradeCluster,
  renewClusterCerts,
  rotateClusterCA,
  doctorCluster,
  reconcileCluster,
  getClusterGate,
  clusterNodeService,
  removeClusterNode,
} from '../../api/clusters.ts';
import { getConsulUILogin, revealConsulManagementToken, rotateConsulGossip } from '../../api/consul.ts';
import { ClusterOpsSection } from '../clusters/ClusterOpsSection';
import { ConsulClusterSettingsPanel } from './ConsulClusterSettingsPanel';
import type { ConsulPageState } from './useConsulPage';

export function ConsulOpsSection({ c }: { c: ConsulPageState }) {
  const {
    cluster,
    status,
    clusterNodes,
    nodeConfigs,
    isAdmin,
    deployVer,
    setDeployVer,
    upVer,
    setUpVer,
    proxyEnabled,
    confirmSwap,
    setConfirmSwap,
    tab,
    opsSubTab,
    setOpsSubTab,
    setShowJoin,
    setNodeConfigTarget,
    setGateView,
    setUiLogin,
    setRevealedToken,
    setPwAction,
    setErr,
    openTask,
    openNodeLogs,
    toast,
    loadList,
    loadDetail,
    onUninstall,
    tr,
  } = c;

  if (!cluster) return null;

  return (
    <ClusterOpsSection
      product="consul"
      cluster={cluster}
      status={status}
      clusterNodes={clusterNodes}
      nodeConfigs={nodeConfigs}
      isAdmin={isAdmin}
      deployVer={deployVer}
      setDeployVer={setDeployVer}
      upVer={upVer}
      setUpVer={setUpVer}
      proxyEnabled={proxyEnabled}
      confirmSwap={confirmSwap}
      setConfirmSwap={setConfirmSwap}
      section={tab === 'ops' ? 'ops' : 'status'}
      opsSubTab={opsSubTab}
      onOpsSubTabChange={setOpsSubTab}
      clusterSettingsPanel={<ConsulClusterSettingsPanel c={c} />}
      onError={setErr}
      onOpenJoin={() => setShowJoin(true)}
      onConfigureNode={(node) => setNodeConfigTarget(node)}
      onOpenLogs={(node) => openNodeLogs(cluster.id, node.node_id, node.name)}
      onDeploy={async () => {
        const r = await deployCluster(cluster.id, { version: deployVer.trim() || 'latest', confirm_swap: confirmSwap });
        if (r.task?.id) openTask(r.task.id, tr('部署 Consul 集群', 'Deploy Consul Cluster'));
      }}
      onUpgrade={async () => {
        const r = await upgradeCluster(cluster.id, { version: upVer.trim() || 'latest', confirm_single_node: clusterNodes.length <= 1 });
        if (r.task?.id) openTask(r.task.id, tr('升级 Consul 集群', 'Upgrade Consul Cluster'));
      }}
      onRenewCerts={async () => {
        const r = await renewClusterCerts(cluster.id, { confirm_single_node: clusterNodes.length <= 1 });
        if (r.task?.id) openTask(r.task.id, tr('续期 Consul 证书', 'Renew Consul Certs'));
      }}
      onRotateCA={() => {
        setPwAction({
          title: tr('验证密码并轮换 Consul CA', 'Verify Password & Rotate Consul CA'),
          onSubmit: async (pw) => {
            const r = await rotateClusterCA(cluster.id, { current_password: pw, confirm_single_node: clusterNodes.length <= 1 });
            if (r.task?.id) openTask(r.task.id, tr('轮换 Consul CA', 'Rotate Consul CA'));
          },
        });
      }}
      onRotateGossip={() => {
        setPwAction({
          title: tr('验证密码并轮换 Consul Gossip 密钥', 'Verify Password & Rotate Gossip Key'),
          onSubmit: async (pw) => {
            const r = await rotateConsulGossip(cluster.id, pw);
            if (r.task?.id) openTask(r.task.id, tr('轮换 Consul Gossip 密钥', 'Rotate Gossip Key'));
          },
        });
      }}
      onDoctor={async () => {
        const r = await doctorCluster(cluster.id);
        const okCount = r.report?.checks?.filter((x) => x.status === 'OK').length || 0;
        const failCount = r.report?.checks?.filter((x) => x.status === 'FAIL').length || 0;
        toast[failCount > 0 ? 'error' : 'success'](
          tr(`体检完成：${okCount} 通过 / ${failCount} 失败`, `Doctor finished: ${okCount} OK / ${failCount} FAIL`),
        );
        await loadDetail();
      }}
      onReconcile={async () => {
        const r = await reconcileCluster(cluster.id);
        toast.success(r.report?.message || tr('核对完成', 'Reconciliation complete'));
        await loadDetail();
      }}
      onRevealRootToken={() => {
        setPwAction({
          title: tr('验证密码并查看 Management Token', 'Verify Password & Reveal Management Token'),
          onSubmit: async (pw) => {
            const r = await revealConsulManagementToken(cluster.id, pw);
            setRevealedToken(r.secret_id);
          },
        });
      }}
      onOpenWebUI={(_targetUrl, label) => {
        setPwAction({
          title: tr('验证密码并获取 Consul Web UI 登录凭据', 'Verify Password & Open Consul UI'),
          onSubmit: async (pw) => {
            const r = await getConsulUILogin(cluster.id, pw);
            setUiLogin({ url: r.url, secret_id: r.secret_id, label });
          },
        });
      }}
      onCheckGate={async (node) => {
        const r = await getClusterGate(cluster.id, node.node_id);
        setGateView(r.gate);
      }}
      onRestartNode={async (node) => {
        const r = await clusterNodeService(cluster.id, node.node_id, 'restart', { confirm_single_node: clusterNodes.length <= 1 });
        if (r.task?.id) openTask(r.task.id, tr(`重启 Consul 节点 ${node.name}`, `Restart Consul Node ${node.name}`));
      }}
      onRemoveNode={async (node, force) => {
        const r = await removeClusterNode(cluster.id, node.node_id, force);
        if (r.task?.id) openTask(r.task.id, tr(`移除 Consul 节点 ${node.name}`, `Remove Consul Node ${node.name}`));
      }}
      onUninstall={onUninstall}
      onRenamed={async () => {
        await loadList();
        await loadDetail();
      }}
    />
  );
}
