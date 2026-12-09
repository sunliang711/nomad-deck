import { Plus, RefreshCw, Shield } from 'lucide-react';
import { ClusterCreateModal } from '../../components/ClusterCreateModal';
import { ItemSwitcher } from '../../components/ItemSwitcher';
import { UninstallClusterModal } from '../../components/UninstallClusterModal';
import { Button, Card, EmptyState, ErrorAlert, LoadingState, PageHeader, PasswordConfirmModal, SectionTabs } from '../../components/UI';
import { useVaultPage } from './useVaultPage';
import { VaultAuthMountModal } from './VaultAuthMountModal';
import { VaultCustodyTab } from './VaultCustodyTab';
import { VaultDownloadModal } from './VaultDownloadModal';
import { VaultGateModal } from './VaultGateModal';
import { VaultJoinModal } from './VaultJoinModal';
import { VaultKVMountModal } from './VaultKVMountModal';
import { VaultManageTab } from './VaultManageTab';
import { VaultOpsSection } from './VaultOpsSection';
import { VaultRootTokenModal } from './VaultRootTokenModal';
import { VaultSnapshotsTab } from './VaultSnapshotsTab';
import { VaultUILoginModal } from './VaultUILoginModal';

export function VaultPage() {
  const v = useVaultPage();
  const { clusters, nodes, selectedId, setSelectedId, loadingList, status, snapshots, policies, err, setErr, uninstallPlan, setUninstallPlan, showCreate, setShowCreate, pwAction, setPwAction, toast, tab, setTab, loadList, loadDetail, cluster, clusterNodes, custody, isAdmin, tr, openTask } = v;

  if (loadingList) return <LoadingState label={tr('正在加载 Vault 集群…', 'Loading Vault clusters...')} />;

  return (
    <div className="space-y-5">
      <PageHeader
        title={tr('Vault 集群', 'Vault Clusters')}
        subtitle={tr('管理 Raft HA Vault 集群、Shamir 密钥托管解封、Raft 快照与 Auth/Policy/KV', 'Manage Raft HA Vault clusters, Shamir key custody & auto-unseal, Raft snapshots, and Auth/Policy/KV')}
        actions={
          <>
            <Button title={tr('每 30 秒自动刷新', 'Auto-refreshes every 30s')} onClick={() => void loadDetail()}>
              <RefreshCw className="h-4 w-4" />
              <span>{tr('刷新', 'Refresh')}</span>
            </Button>
            {isAdmin && (
              <Button variant="primary" onClick={() => setShowCreate(true)}>
                <Plus className="h-4 w-4" />
                <span>{tr('新建 Vault 集群', 'New Vault Cluster')}</span>
              </Button>
            )}
          </>
        }
      />

      <ErrorAlert message={err} onClose={() => setErr('')} />

      {!cluster ? (
        <Card>
          <EmptyState icon={<Shield className="w-6 h-6" />} title={tr('暂无 Vault 集群', 'No Vault Clusters')} description={tr('Vault 负责安全存储密钥与凭据。先接入主机，再选择节点、创建配置并部署服务。', 'Vault securely stores secrets and credentials. Enroll hosts first, then select nodes, create a config, and deploy.')} action={isAdmin && <Button variant="primary" onClick={() => setShowCreate(true)}>{tr('创建第一个 Vault 集群', 'Create First Vault Cluster')}</Button>} />
        </Card>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <ItemSwitcher
              label={tr('Vault 集群', 'Vault Cluster')}
              selectedId={selectedId}
              onSelect={setSelectedId}
              items={clusters.map((c) => {
                const isSelected = c.id === selectedId;
                const anyInstalled =
                  isSelected &&
                  clusterNodes.some(
                    (n: any) => Boolean(n.installed_version) || (n.install_state && n.install_state !== 'pending') || n.service_status === 'active',
                  );
                const awaitInit = c.init_state === 'uninitialized' && anyInstalled;
                return {
                  id: c.id,
                  name: c.name,
                  status: awaitInit ? 'sealed' : c.init_state === 'uninitialized' ? 'uninitialized' : c.health_status,
                  statusLabel: awaitInit ? tr('已安装 · 待初始化', 'Installed · Awaiting Init') : undefined,
                };
              })}
            />
            <SectionTabs
              tabs={[
                { id: 'status', label: tr('集群状态详情', 'Cluster Status') },
                ...(isAdmin
                  ? [{ id: 'ops', label: tr('集群运维', 'Cluster Ops'), title: tr('版本升级、证书续期与 CA 轮换、集群体检、状态核对及卸载等运维操作', 'Rolling upgrade, cert renewal & CA rotation, cluster doctor, reconcile, and uninstall operations') }]
                  : []),
                { id: 'custody', label: tr('初始化与密钥托管', 'Init & Key Custody'), title: tr('控制面托管 Vault Unseal Key（Shamir 门限分片）与短时效运维 Token，支持自动解封、Rekey 轮换及签发临时 Root Token', 'Control plane custodies Shamir unseal shares and short-lived admin tokens for auto-unseal, rekeying, and emergency root tokens') },
                { id: 'manage', label: 'Auth / Policy / KV', title: tr('管理 Vault 认证挂载（Userpass/JWT/AppRole）、HCL 权限策略（Policy）以及 KV v2 密钥引擎', 'Manage Vault Auth methods, HCL policies, and KV v2 secret engines') },
                { id: 'snapshots', label: tr('Raft 快照', 'Raft Snapshots'), badge: snapshots.length, title: tr('对 Vault Integrated Storage (Raft) 后端状态执行一致性快照备份与在线恢复', 'Take consistent Raft storage snapshots and perform online restores') },
              ]}
              active={tab}
              onChange={setTab}
            />
          </div>

          {(tab === 'status' || (tab === 'ops' && isAdmin)) && <VaultOpsSection v={v} />}

          {tab === 'custody' && <VaultCustodyTab v={v} />}

          {tab === 'snapshots' && <VaultSnapshotsTab v={v} />}

          {tab === 'manage' && <VaultManageTab v={v} />}
        </div>
      )}

      <VaultGateModal v={v} />

      <ClusterCreateModal
        open={showCreate}
        product="vault"
        nodes={nodes}
        onClose={() => setShowCreate(false)}
        onCreated={async (id) => {
          await loadList();
          setSelectedId(id);
          setTab('status');
          toast.success(tr('集群配置已创建，请继续部署服务', 'Cluster config created. Continue to deploy.'));
        }}
      />

      <VaultKVMountModal v={v} />

      <VaultAuthMountModal v={v} />

      <VaultJoinModal v={v} />

      <PasswordConfirmModal
        open={Boolean(pwAction)}
        title={pwAction?.title || ''}
        onClose={() => setPwAction(null)}
        onConfirm={async (pw) => {
          if (pwAction) await pwAction.run(pw);
        }}
      />

      <VaultUILoginModal v={v} />

      <VaultRootTokenModal v={v} />

      <VaultDownloadModal v={v} />

      <UninstallClusterModal
        open={Boolean(uninstallPlan)}
        cluster={cluster || null}
        plan={uninstallPlan}
        onClose={() => setUninstallPlan(null)}
        onSubmitted={(taskId) => {
          if (taskId) openTask(taskId, tr(`卸载 Vault: ${cluster?.name || ''}`, `Uninstall Vault: ${cluster?.name || ''}`));
          void loadList();
        }}
      />
    </div>
  );
}
