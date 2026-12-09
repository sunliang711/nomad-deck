import { useParams } from 'react-router-dom';
import { Activity, Plus, RefreshCw } from 'lucide-react';
import * as nodesApi from '../../api/nodes.ts';
import type { InfraTab } from './navigation';
import { HostBatchAddModal } from './HostBatchAddModal';
import {
  Button,
  Card,
  ErrorAlert,
  LoadingState,
  PageHeader,
  PasswordConfirmModal,
  SectionTabs,
} from '../../components/ui';
import { useInfraPage } from './useInfraPage';
import { GenerateKeyModal } from './GenerateKeyModal';
import { HostDetail } from './HostDetail';
import { HostEditModal } from './HostEditModal';
import { HostOnboarding } from './HostOnboarding';
import { HostStats } from './HostStats';
import { HostTable } from './HostTable';
import { ImportKeyModal } from './ImportKeyModal';
import { PushKeyModal } from './PushKeyModal';
import { SSHKeyList } from './SSHKeyList';

export function InfraPage() {
  const { nodeId = '' } = useParams();
  // 主机变化时隔离详情档案、预检状态与弹窗状态，避免跨主机复用。
  return <InfraRuntimePage key={nodeId} nodeId={nodeId} />;
}

/** Infrastructure page: host list, host detail and SSH key library. */
function InfraRuntimePage({ nodeId }: { nodeId: string }) {
  const v = useInfraPage(nodeId);
  const { isAdmin, tr, toast, topTab, keys, nodes, loading, err, setErr, metricsBusy, setShowGenKey, setShowImportKey, showBatchAdd, setShowBatchAdd, pwResetNode, setPwResetNode, switchTopTab, load, openAddNode, refreshAllMetrics } = v;

  return (
    <div className="space-y-5">
      <PageHeader
        title={tr('基础设施', 'Infrastructure')}
        subtitle={
          nodeId
            ? tr('查看当前主机的实时资源、环境预检档案、SSH 连接指纹与节点身份。', 'View live resources, preflight checks, SSH fingerprint, and node identity for this host.')
            : tr('纳管 Linux 主机节点、SSH Ed25519 密钥库、主机体检与 Docker Engine 管理', 'Manage Linux host nodes, SSH Ed25519 keys, host preflight checks, and Docker Engine')
        }
        actions={
          <>
            <Button onClick={() => void load()}>
              <RefreshCw className="h-4 w-4" />
              <span>{tr('刷新', 'Refresh')}</span>
            </Button>
            {isAdmin && !nodeId && topTab === 'nodes' && (
              <>
                <Button disabled={metricsBusy || nodes.length === 0} onClick={() => void refreshAllMetrics()}>
                  <Activity className="h-4 w-4" />
                  <span>{metricsBusy ? tr('采集中...', 'Collecting...') : tr('采集实时负载', 'Refresh Metrics')}</span>
                </Button>
                <Button
                  onClick={() => {
                    if (keys.length === 0) {
                      openAddNode();
                      return;
                    }
                    setShowBatchAdd(true);
                  }}
                >
                  <Plus className="h-4 w-4" />
                  <span>{tr('批量添加', 'Add in Bulk')}</span>
                </Button>
                <Button variant="primary" onClick={openAddNode}>
                  <Plus className="h-4 w-4" />
                  <span>{tr('新增主机', 'Add Host')}</span>
                </Button>
              </>
            )}
            {isAdmin && !nodeId && topTab === 'keys' && (
              <>
                <Button onClick={() => setShowImportKey(true)}>{tr('导入私钥', 'Import Private Key')}</Button>
                <Button variant="primary" onClick={() => setShowGenKey(true)}>
                  <Plus className="h-4 w-4" />
                  <span>{tr('生成 Ed25519', 'Generate Ed25519')}</span>
                </Button>
              </>
            )}
          </>
        }
      />

      <ErrorAlert message={err} onClose={() => setErr('')} />

      {loading ? (
        <LoadingState label={tr('正在加载基础设施数据...', 'Loading infrastructure data...')} />
      ) : (
        <>
          <SectionTabs
            tabs={[
              { id: 'nodes', label: tr('主机节点', 'Host Nodes'), badge: nodes.length },
              {
                id: 'keys',
                label: tr('SSH 密钥库', 'SSH Keys'),
                badge: keys.length,
                tip: tr('控制面使用 Ed25519 私钥免密登录目标主机（首次连接支持 TOFU 主机指纹信任）。', 'The control plane uses Ed25519 private keys to access managed hosts (TOFU host key pinning on first connect).'),
              },
            ]}
            active={nodeId ? 'nodes' : topTab}
            onChange={(id) => switchTopTab(id as InfraTab)}
          />

      {nodeId && <HostDetail v={v} />}

      {!nodeId && topTab === 'nodes' && (
        <div className="space-y-4">
          <HostStats v={v} />

        <Card>
          {nodes.length === 0 ? (
            <HostOnboarding v={v} />
          ) : (
            <HostTable v={v} />
          )}
        </Card>
        </div>
      )}

      {!nodeId && topTab === 'keys' && (
        <SSHKeyList v={v} />
      )}
        </>
      )}

      {/* Generate SSH key modal */}
      {isAdmin && (
        <HostBatchAddModal open={showBatchAdd} keys={keys} onClose={() => setShowBatchAdd(false)} onDone={() => load()} />
      )}

      <GenerateKeyModal v={v} />

      <ImportKeyModal v={v} />

      <HostEditModal v={v} />

      <PushKeyModal v={v} />

      <PasswordConfirmModal
        open={Boolean(pwResetNode)}
        title={tr(`重置主机指纹：${pwResetNode?.name || ''}`, `Reset Host Fingerprint: ${pwResetNode?.name || ''}`)}
        description={tr('重置后下次连接将重新通过 TOFU 固定该节点公钥指纹。', 'The next SSH connection will re-pin this node’s host key fingerprint via TOFU.')}
        onClose={() => setPwResetNode(null)}
        onConfirm={async (pw) => {
          if (!pwResetNode) return;
          const target = pwResetNode;
          await nodesApi.resetNodeFingerprint(target.id, pw);
          toast.success(tr(`已重置 ${target.name} 主机指纹`, `Reset host fingerprint for ${target.name}`), { position: 'top-right' });
          await load();
        }}
      />
    </div>
  );
}
