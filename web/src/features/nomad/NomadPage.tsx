import { Boxes, Plus, RefreshCw } from 'lucide-react';
import { Button, Card, EmptyState, ErrorAlert, LoadingState, PageHeader, PasswordConfirmModal, SectionTabs } from '../../components/UI';
import { NomadWorkbench } from '../../components/NomadWorkbench';
import { ItemSwitcher } from '../../components/ItemSwitcher';
import { UninstallClusterModal } from '../../components/UninstallClusterModal';
import { ClusterCreateModal } from '../../components/ClusterCreateModal';
import { NomadNodeConfigModal } from './NomadNodeConfigModal';
import { useNomadPage } from './useNomadPage';
import { NomadDownloadModal } from './NomadDownloadModal';
import { NomadGateModal } from './NomadGateModal';
import { NomadGovernanceTab } from './NomadGovernanceTab';
import { NomadJoinModal } from './NomadJoinModal';
import { NomadManagementTokenModal } from './NomadManagementTokenModal';
import { NomadOpsSection } from './NomadOpsSection';
import { NomadRevealedTokenModal } from './NomadRevealedTokenModal';
import { NomadRoleModal } from './NomadRoleModal';
import { NomadSnapshotsTab } from './NomadSnapshotsTab';
import { NomadTenantModal } from './NomadTenantModal';
import { NomadTokenModal } from './NomadTokenModal';
import { NomadUILoginModal } from './NomadUILoginModal';

export function NomadPage() {
  const v = useNomadPage();
  const { clusters, nodes, selectedId, setSelectedId, loadingList, status, snapshots, pools, uninstallPlan, setUninstallPlan, err, setErr, showCreate, setShowCreate, configMember, setConfigMember, configMemberTab, setConfigMemberTab, pwAction, setPwAction, toast, queryNs, querySub, tab, setTab, loadList, loadOpsTab, loadGovernance, cluster, isAdmin, tr, openTask } = v;

  if (loadingList) return <LoadingState label={tr('正在加载 Nomad 集群…', 'Loading Nomad clusters...')} />;

  return (
    <div className="space-y-5">
      <PageHeader
        title={tr('Nomad 集群', 'Nomad Clusters')}
        subtitle={tr('管理 Nomad Server/Client 编排、运行态工作台、Raft 快照与 ACL 多租户治理', 'Manage Nomad Server/Client orchestration, runtime workbench, Raft snapshots, and ACL multi-tenant governance')}
        actions={
          <>
            <Button onClick={() => { void loadList(); if (tab === 'status' || tab === 'ops' || tab === 'snapshots') void loadOpsTab(); if (tab === 'governance') void loadGovernance(); }}>
              <RefreshCw className="h-4 w-4" />
              <span>{tr('刷新', 'Refresh')}</span>
            </Button>
            {isAdmin && (
              <Button variant="primary" onClick={() => setShowCreate(true)}>
                <Plus className="h-4 w-4" />
                <span>{tr('新建 Nomad 集群', 'New Nomad Cluster')}</span>
              </Button>
            )}
          </>
        }
      />

      <ErrorAlert message={err} onClose={() => setErr('')} />

      {!cluster ? (
        <Card>
          <EmptyState icon={<Boxes className="w-6 h-6" />} title={tr('暂无 Nomad 集群', 'No Nomad Clusters')} description={tr('Nomad 负责调度与运行工作负载。先接入主机，再选择节点、创建配置并部署服务。', 'Nomad schedules and runs your workloads. Enroll hosts first, then select nodes, create a config, and deploy.')} action={isAdmin && <Button variant="primary" onClick={() => setShowCreate(true)}>{tr('创建第一个 Nomad 集群', 'Create First Nomad Cluster')}</Button>} />
        </Card>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <ItemSwitcher
              label={tr('Nomad 集群', 'Nomad Cluster')}
              selectedId={selectedId}
              onSelect={setSelectedId}
              items={clusters.map((c) => ({
                id: c.id,
                name: c.name,
                status: c.init_state === 'uninitialized' ? 'uninitialized' : c.health_status,
              }))}
            />
            <SectionTabs
              tabs={[
                { id: 'status', label: tr('集群状态详情', 'Cluster Status') },
                ...(isAdmin
                  ? [{ id: 'ops', label: tr('集群运维', 'Cluster Ops'), title: tr('集群配置、版本升级、证书与 Gossip 密钥轮换、集群体检与卸载等运维操作', 'Cluster configuration, rolling upgrade, certificate & gossip rotation, cluster doctor, and uninstall operations') }]
                  : []),
                { id: 'workbench', label: tr('运行态工作台', 'Workbench'), title: tr('实时查看与管理 Nomad Clients、Servers、拓扑容量、CSI 存储、Variables 与 Evaluations', 'Inspect and manage Nomad Clients, Servers, Topology, CSI Storage, Variables, and Evaluations') },
                { id: 'governance', label: tr('治理 (Namespace / Pool / ACL)', 'Governance (Namespace / Pool / ACL)'), title: tr('配置多租户命名空间（Namespace）、节点资源池（Node Pool）与访问控制（ACL Policy / Role / Token）', 'Configure Namespaces, Node Pools, and ACL Policies / Roles / Tokens') },
                { id: 'snapshots', label: tr('Raft 快照', 'Raft Snapshots'), badge: snapshots.length, title: tr('保存与恢复 Nomad Server Raft 状态机中的任务、变量与 ACL 快照', 'Save and restore Nomad Server Raft state snapshots') },
              ]}
              active={tab}
              onChange={setTab}
            />
          </div>

          {(tab === 'status' || (tab === 'ops' && isAdmin)) && <NomadOpsSection v={v} />}

          {tab === 'workbench' && (
            <NomadWorkbench
              key={selectedId}
              clusterId={selectedId}
              initialNamespace={queryNs}
              initialSubTab={querySub}
            />
          )}
          {tab === 'snapshots' && <NomadSnapshotsTab v={v} />}

          {tab === 'governance' && <NomadGovernanceTab v={v} />}
        </div>
      )}
      <NomadTenantModal v={v} />

      <NomadTokenModal v={v} />

      <NomadRoleModal v={v} />

      <NomadJoinModal v={v} />

      <NomadGateModal v={v} />

      <ClusterCreateModal
        open={showCreate}
        product="nomad"
        nodes={nodes}
        onClose={() => setShowCreate(false)}
        onCreated={async (id) => {
          await loadList();
          setSelectedId(id);
          setTab('status');
          toast.success(tr('集群配置已创建，请继续部署服务', 'Cluster config created. Continue to deploy.'));
        }}
      />

      <PasswordConfirmModal
        open={Boolean(pwAction)}
        title={pwAction?.title || ''}
        onClose={() => setPwAction(null)}
        onConfirm={async (pw) => {
          if (pwAction) await pwAction.run(pw);
        }}
      />
      <NomadUILoginModal v={v} />

      <NomadManagementTokenModal v={v} />

      <NomadRevealedTokenModal v={v} />

      <NomadDownloadModal v={v} />

      <UninstallClusterModal
        open={Boolean(uninstallPlan)}
        cluster={cluster || null}
        plan={uninstallPlan}
        onClose={() => setUninstallPlan(null)}
        onSubmitted={(taskId) => {
          if (taskId) openTask(taskId, tr(`卸载 Nomad: ${cluster?.name || ''}`, `Uninstall Nomad: ${cluster?.name || ''}`));
          void loadList();
        }}
      />

      <NomadNodeConfigModal
        open={Boolean(configMember)}
        cluster={cluster || null}
        member={configMember}
        nodePools={pools.map((p) => p.name)}
        initialTab={configMemberTab}
        onClose={() => {
          setConfigMember(null);
          setConfigMemberTab(undefined);
        }}
        onSubmitted={async (taskId, title) => {
          if (taskId) openTask(taskId, title || tr('更新节点配置', 'Update Node Config'));
          else toast.success(tr('节点配置已保存（将在部署时生效）', 'Node config saved (takes effect on deploy)'));
          await loadOpsTab();
        }}
      />
    </div>
  );
}
