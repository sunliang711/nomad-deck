import { Network, Plus, RefreshCw } from 'lucide-react';
import { ClusterCreateModal } from '../../components/ClusterCreateModal';
import { ItemSwitcher } from '../../components/ItemSwitcher';
import { UninstallClusterModal } from '../../components/UninstallClusterModal';
import { Button, Card, EmptyState, ErrorAlert, Input, LoadingState, Modal, PageHeader, PasswordConfirmModal, SecretInput, SectionTabs } from '../../components/ui';
import { ConsulGateModal } from './ConsulGateModal';
import { ConsulGovernanceTab } from './ConsulGovernanceTab';
import { ConsulJoinModal } from './ConsulJoinModal';
import { ConsulKVWorkbench } from './ConsulKVWorkbench';
import { ConsulNodeConfigModal } from './ConsulNodeConfigModal';
import { ConsulOpsSection } from './ConsulOpsSection';
import { ConsulServicesTab } from './ConsulServicesTab';
import { ConsulSnapshotsTab } from './ConsulSnapshotsTab';
import { ConsulUILoginModal } from './ConsulUILoginModal';
import { useConsulPage } from './useConsulPage';

export function ConsulPage() {
  const c = useConsulPage();
  const {
    clusters,
    nodes,
    selectedId,
    setSelectedId,
    loadingList,
    snapshots,
    err,
    setErr,
    uninstallPlan,
    setUninstallPlan,
    showCreate,
    setShowCreate,
    pwAction,
    setPwAction,
    dlModal,
    setDlModal,
    dlPw,
    setDlPw,
    dlPass,
    setDlPass,
    dlErr,
    setDlErr,
    tab,
    setTab,
    loadList,
    loadDetail,
    cluster,
    isAdmin,
    tr,
    openTask,
  } = c;

  if (loadingList) return <LoadingState label={tr('正在加载 Consul 集群…', 'Loading Consul clusters...')} />;

  return (
    <div className="space-y-5">
      <PageHeader
        title={tr('Consul 集群', 'Consul Clusters')}
        subtitle={tr('管理 Consul 服务发现、Connect 服务网格 CA、.consul DNS 转发、KV 与 ACL 策略', 'Manage Consul service discovery, Connect mesh CA, .consul DNS forwarding, KV and ACLs')}
        actions={
          <>
            <Button title={tr('每 30 秒自动刷新', 'Auto-refreshes every 30s')} onClick={() => void loadDetail()}>
              <RefreshCw className="h-4 w-4" />
              <span>{tr('刷新', 'Refresh')}</span>
            </Button>
            {isAdmin && (
              <Button variant="primary" onClick={() => setShowCreate(true)}>
                <Plus className="h-4 w-4" />
                <span>{tr('新建 Consul 集群', 'New Consul Cluster')}</span>
              </Button>
            )}
          </>
        }
      />

      <ErrorAlert message={err} onClose={() => setErr('')} />

      {!cluster ? (
        <Card>
          <EmptyState
            icon={<Network className="w-6 h-6" />}
            title={tr('暂无 Consul 集群', 'No Consul Clusters')}
            description={tr('Consul 提供服务注册与发现、KV 配置存储、mTLS Connect 服务网格及 .consul 域名解析。接入主机后即可一键部署（不部署 Consul 时对现有 Nomad / Vault 无任何影响）。', 'Consul provides service discovery, KV store, Connect mTLS mesh, and .consul DNS. Optional: existing Nomad and Vault workflows remain completely unaffected when no Consul cluster is deployed.')}
            action={
              isAdmin && (
                <Button variant="primary" onClick={() => setShowCreate(true)}>
                  {tr('创建第一个 Consul 集群', 'Create First Consul Cluster')}
                </Button>
              )
            }
          />
        </Card>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <ItemSwitcher
              label={tr('Consul 集群', 'Consul Cluster')}
              selectedId={selectedId}
              onSelect={setSelectedId}
              items={clusters.map((item) => ({
                id: item.id,
                name: item.name,
                status: item.init_state === 'uninitialized' ? 'uninitialized' : item.health_status,
              }))}
            />
            <SectionTabs
              tabs={[
                { id: 'status', label: tr('集群状态详情', 'Cluster Status') },
                ...(isAdmin ? [{ id: 'ops', label: tr('集群运维', 'Cluster Ops') }] : []),
                { id: 'services', label: tr('服务与 Connect CA', 'Services & Mesh CA') },
                { id: 'kv', label: 'Consul KV' },
                { id: 'governance', label: tr('Intentions 与 ACL', 'Intentions & ACL') },
                { id: 'snapshots', label: tr('Raft 快照', 'Raft Snapshots'), badge: snapshots.length },
              ]}
              active={tab}
              onChange={setTab}
            />
          </div>

          {(tab === 'status' || (tab === 'ops' && isAdmin)) && <ConsulOpsSection c={c} />}
          {tab === 'services' && <ConsulServicesTab c={c} />}
          {tab === 'kv' && <ConsulKVWorkbench c={c} />}
          {tab === 'governance' && <ConsulGovernanceTab c={c} />}
          {tab === 'snapshots' && <ConsulSnapshotsTab c={c} />}
        </div>
      )}

      <ClusterCreateModal
        open={showCreate}
        product="consul"
        nodes={nodes}
        onClose={() => setShowCreate(false)}
        onCreated={async (id) => {
          setSelectedId(id);
          await loadList();
        }}
      />

      <ConsulJoinModal c={c} />
      <ConsulNodeConfigModal c={c} />
      <ConsulGateModal c={c} />
      <ConsulUILoginModal c={c} />

      <UninstallClusterModal
        open={Boolean(uninstallPlan)}
        cluster={cluster}
        plan={uninstallPlan}
        onClose={() => setUninstallPlan(null)}
        onSubmitted={(taskId) => {
          setUninstallPlan(null);
          if (taskId) openTask(taskId, tr('卸载 Consul 集群', 'Uninstall Consul Cluster'));
        }}
      />

      <PasswordConfirmModal
        open={Boolean(pwAction)}
        title={pwAction?.title || ''}
        onClose={() => setPwAction(null)}
        onConfirm={async (pw) => {
          await pwAction?.onSubmit(pw);
          setPwAction(null);
        }}
      />

      <Modal open={Boolean(dlModal)} title={dlModal?.title || ''} onClose={() => setDlModal(null)}>
        <form
          className="space-y-3 text-xs"
          onSubmit={async (e) => {
            e.preventDefault();
            setDlErr('');
            try {
              await dlModal?.run(dlPw, dlPass);
              setDlModal(null);
            } catch (ex: unknown) {
              setDlErr(ex instanceof Error ? ex.message : tr('操作失败', 'Operation failed'));
            }
          }}
        >
          <ErrorAlert message={dlErr} onClose={() => setDlErr('')} />
          <SecretInput label={tr('当前管理员密码', 'Current Admin Password')} required value={dlPw} onChangeValue={setDlPw} autoComplete="current-password" />
          <Input label={tr('快照加密口令（若未加密留空）', 'Snapshot Passphrase (optional)')} type="password" value={dlPass} onChange={(e) => setDlPass(e.target.value)} />
          <div className="flex justify-end gap-2">
            <Button type="button" onClick={() => setDlModal(null)}>{tr('取消', 'Cancel')}</Button>
            <Button type="submit" variant="primary">{tr('确认执行', 'Confirm')}</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
